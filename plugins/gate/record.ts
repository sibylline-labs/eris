/**
 * record.ts — `eris gate record` and `eris gate skip`: hash the artifact, snapshot the active doctrine
 * posture, upload each media file, and append the receipt under a comment id this run chose.
 *
 * Invariants:
 *  - Every evidence file is read and checked before the first upload, so a bad flag sends nothing.
 *  - Inline evidence (text, files, a review report and its body) passes the secret scan before
 *    anything is uploaded or posted; a hit refuses the whole receipt, naming the flag and the rule ids,
 *    never the text. A build's own rules (`WriteRun.extraSecretRules`) run beside the built-in ones wherever
 *    this file scans, and a scan that throws refuses the receipt too.
 *  - An upload the store recorded with other bytes posts no receipt.
 *  - A PASS/AMENDED receipt carries a gzip copy of its artifact (check re-hashes it once the file is
 *    gone), unless the bytes are not UTF-8 text, the secret scan matches, or it encodes past the cap:
 *    a match drops the copy, never the receipt.
 *  - `skipGate` is the only writer of SKIPPED. A doctrine-shaped grant holds only as
 *    `doctrine:<posture>` that `--doctrine` bears out; a repo-shaped one only as `repo:no-eris-yaml` on
 *    `define-future` in a repo with no root `eris.yaml`. A human grant is prose, recorded as given.
 *  - A passing `understand-scope` over more registered surfaces than one change may cross is refused
 *    before any upload or write, unless it carries a `carve-override:` line (slice.ts).
 *  - A passing receipt whose evidence `check` would read as `incomplete` (shape.ts) is refused before
 *    any upload, write or mandate use: the run that recorded it could not heal it.
 *  - A passing floor-gate receipt keeps the replaced targets of the one it supersedes, unless it says
 *    `replaces: none <reason>` itself: check reads only a gate's latest, so a dropped target would drop
 *    the parity it owes.
 *  - The write is retried on a 429 with the same comment id, which the gateway dedupes on.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type * as Redacted from "effect/Redacted";
import {
  activePosture,
  appendReceipt,
  ASSET_MAX_BYTES,
  BLEED_REDUCING,
  COPY_MAX_BYTES,
  DEFINE_FUTURE_GATE,
  DOCTRINE_GRANT,
  decodeListedReceipt,
  deriveReviewPass,
  doctrineGrantPosture,
  doctrineShaped,
  doctrineSkipBlocker,
  DOOR_SIGNOFF,
  doorSignoffScope,
  type DoctrineRead,
  type EndorsedFinding,
  GATE_NAME,
  GATE_RECEIPT_SCHEMA,
  GATE_RECEIPT_SCHEMA_V3,
  GATE_USER_IMPACTS,
  type GateActor,
  type GateArtifact,
  type GateArtifactCopy,
  type GateDoctrine,
  type GateEvidence,
  type GateInlineKind,
  type GateMediaKind,
  type GateReceipt,
  type GateReceiptV2,
  type GateReviewEffort,
  type GateReviewFinding,
  type GateReviewReport,
  type GatesEndpoint,
  type GateUserImpact,
  type GateVerdict,
  effortMeets,
  hasValidMandateStamp,
  INLINE_MAX_BYTES,
  independenceFailure,
  ISSUE_KEY,
  isAtOrAfterCutover,
  isGateReviewReportEvidence,
  isBlankGrant,
  isHumanGrant,
  isNonReviewerActor,
  isValidReceiptActor,
  isValidTargetRepo,
  type KnownActors,
  listReceipts,
  type MandateHandle,
  NO_ERIS_YAML_GRANT,
  noErisYamlSkipBlocker,
  type ParsedGateReviewReport,
  parseReviewReport,
  policyHash,
  readDoctrine,
  RECEIPT_GATE_MAX_LENGTH,
  RECEIPT_ISSUE_MAX_LENGTH,
  REMEDIATE_GATE,
  repoGrantShaped,
  reviewEndorseScope,
  reviewReceiptBindingFailure,
  reviewReportDigest,
  safeCommentId,
  SHA256_HEX,
  sha256Hex,
  UNLOCK_ACTIONS,
  uploadAsset,
  type RetryOpts,
  retryRateLimited,
} from "eris/gates-contract";
import { type ExtraSecretRules, scanStrings } from "eris/outbound-scan";
import { shownWord } from "../../src/cli/plugin";
import { FINAL_GATES, locateArtifact, rebuildEvidence, recordedAtEvidence } from "./artifact";
import { type EvidenceKind, owedBy, unmet } from "./burden";
import { assertValidListing, precondition, stop, unwrap, usage } from "./failure";
import { effectiveClass } from "./floor";
import { type Git, mergeCommitHead, repoRoot } from "./git";
import { activeReplaces, isFloorGate, parseReplacesLines } from "./impact";
import type { PulledTree, ReceiptLink } from "./index";
import { doorSignoffMandateCommands, lowerImpactMandateCommands, proseCutoverState, type ReceiptMandateVerb, SURFACE_WIDEN } from "./mandate";
import { evidenceLines, shapeGap } from "./shape";
import { refuseMegaSlice, SCOPE_GATE } from "./slice";

/** What a write needs from its run: the store, git, where relative paths resolve from, the clock and the 429 policy. */
export interface WriteRun {
  readonly ep: GatesEndpoint;
  readonly g: Git;
  readonly cwd: string;
  readonly now: Date;
  readonly retry: RetryOpts;
  /** The pulled tree: a receipt whose doctrine is its file carries its `resolution`. */
  readonly pulled?: PulledTree | null | undefined;
  /** Told, on stderr, of a step still running after `SLOW_STEP_MS`, so a slow record names what it waits on. */
  readonly progress?: ((line: string) => void) | undefined;
  /** The build's own secret rules (`GateDefaults.extraSecretRules`), run beside the built-in ones. */
  readonly extraSecretRules?: ExtraSecretRules | undefined;
}

/** How long a step runs before it is named on stderr. */
export const SLOW_STEP_MS = 5000;

/** Runs `fn`; when it outlasts `SLOW_STEP_MS`, says what it is waiting on, then how long it took. Quiet for a fast step. */
export async function timedStep<A>(run: Pick<WriteRun, "progress">, label: string, fn: () => Promise<A>, slowMs = SLOW_STEP_MS): Promise<A> {
  const say = run.progress;
  if (say === undefined) return fn();
  const t0 = Date.now();
  let named = false;
  const timer = setTimeout(() => {
    named = true;
    say(`gate record: waiting on ${label}...`);
  }, slowMs);
  try {
    return await fn();
  } finally {
    clearTimeout(timer);
    if (named) say(`gate record: ${label} took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

const ACTOR_BEARER_TOKEN_RE = /(?:^|[^A-Za-z0-9_])(?:mnd|mct|sib)_[A-Za-z0-9_-]{16,}/i;
const WHY_ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

/** Collapse a `--why` value to a single clean line: strip ANSI escapes, replace line breaks/control/format chars with spaces, collapse whitespace, and trim. */
export function sanitizeWhy(raw: string): string {
  return raw.replace(WHY_ANSI_RE, "").replace(/[\r\n\t\p{Cc}\p{Cf}\u034F\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** The secret rules that match anywhere in `value`, once each. A scan that cannot run stops the write, quoting neither the text nor the error. */
function secretRulesIn(value: unknown, extra: ExtraSecretRules | undefined): string[] {
  try {
    return [...new Set(scanStrings(value, "", extra).map((h) => h.rule))];
  } catch {
    return usage("the secret scan could not run, so the text was not checked; no receipt was posted", "Fix the extra secret rules this eris build supplies, or update eris, and re-run; this check cannot be overridden.", "gate-secret-detected");
  }
}

/** Gate names and issue keys are checked before anything is hashed or sent. */
export function validateTarget(gates: ReadonlyArray<string>, issue: string): void {
  if (issue.length > RECEIPT_ISSUE_MAX_LENGTH || !ISSUE_KEY.test(issue)) usage(`--issue ${safeCommentId(issue)}: not an issue key`, "Pass a key like ABC-123.");
  const bad = gates.filter((g) => g.length > RECEIPT_GATE_MAX_LENGTH || !GATE_NAME.test(g));
  if (gates.length === 0 || bad.length > 0) {
    const shown = bad.map(shownWord).join(", ");
    usage(`gate name(s) not kebab-case: ${shown || "(none given)"}`, "Name gates like plan-review or posture-check.");
  }
}

/** Actor identity is checked before local I/O or gateway writes (never echoing bearer-shaped or control-char inputs). */
function validateActor(actor: string, extra: ExtraSecretRules | undefined): void {
  if (!isValidReceiptActor(actor) || ACTOR_BEARER_TOKEN_RE.test(actor) || secretRulesIn(actor, extra).length > 0) {
    usage("--actor is invalid", "Pass a non-blank single-line actor identifier without control/bidi characters or credential tokens (at most 256 characters).");
  }
}

/** A file's bytes, or `gate-file-unreadable` naming the path (never its bytes). */
export function readFileFor(cwd: string, path: string, flag: string): Buffer {
  try {
    return readFileSync(isAbsolute(path) ? path : resolve(cwd, path));
  } catch {
    return precondition("gate-file-unreadable", `${flag} ${path}: cannot read the file`, `Pass the path of an existing file to ${flag} (relative paths resolve from the current directory).`);
  }
}

/** One `--evidence`/`--log`/... value: inline text, or a file of a kind. */
export type EvidenceInput =
  | { readonly kind: "text"; readonly content: string; readonly name?: string | undefined }
  | { readonly kind: Exclude<GateInlineKind, "text"> | GateMediaKind | "review-report"; readonly path: string };

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

function tooLarge(flag: string, path: string, bytes: number, max = INLINE_MAX_BYTES): never {
  return usage(
    `${flag} ${path}: ${bytes} bytes; ${max === INLINE_MAX_BYTES ? "inline evidence" : "a media file"} is at most ${max}`,
    "Record the part of the file the gate relied on (a failure summary, the last lines of a log).",
    "gate-evidence-too-large",
  );
}

type ReadEvidence =
  | { readonly kind: "text"; readonly content: string; readonly name?: string | undefined }
  | { readonly kind: Exclude<GateInlineKind, "text">; readonly name: string; readonly content: string }
  | { readonly kind: GateMediaKind; readonly name: string; readonly path: string; readonly contentType: string; readonly bytes: Buffer }
  | { readonly kind: "review-report"; readonly name: string; readonly report: GateReviewReport; readonly body: string };

/** Reads and strictly parses one `--review-report` file, failing with `gate-file-unreadable` or `gate-review-report-invalid`. */
export function readReviewReportFile(cwd: string, path: string): ParsedGateReviewReport {
  const bytes = readFileFor(cwd, path, "--review-report");
  const parsed = parseReviewReport(bytes.toString("utf8"), `--review-report ${path}`);
  if (!parsed.ok) stop(parsed.failure);
  return parsed.value;
}

function readEvidence(cwd: string, inputs: ReadonlyArray<EvidenceInput>, parsedReports: ReadonlyMap<string, ParsedGateReviewReport> | undefined, extra: ExtraSecretRules | undefined): ReadEvidence[] {
  const read: ReadEvidence[] = [];
  for (const e of inputs) {
    if (e.kind === "text") {
      const n = Buffer.byteLength(e.content);
      if (n > INLINE_MAX_BYTES) tooLarge("--evidence", "(text)", n);
      read.push({ kind: "text", content: e.content, ...(e.name !== undefined ? { name: e.name } : {}) });
      continue;
    }
    const flag = `--${e.kind}`;
    if (e.kind === "review-report") {
      const parsed = parsedReports?.get(e.path) ?? readReviewReportFile(cwd, e.path);
      read.push({ kind: "review-report", name: basename(e.path), report: parsed.report, body: parsed.body });
      continue;
    }
    if (e.kind === "screenshot" || e.kind === "video") {
      const contentType = MEDIA_TYPES[extname(e.path).toLowerCase()];
      if (contentType === undefined || !contentType.startsWith(e.kind === "video" ? "video/" : "image/")) {
        usage(`${flag} ${e.path}: not a recognised ${e.kind} file`, `Pass ${e.kind === "video" ? ".mp4, .webm or .mov" : ".png, .jpg, .jpeg, .gif or .webp"}.`);
      }
      const bytes = readFileFor(cwd, e.path, flag);
      if (bytes.byteLength > ASSET_MAX_BYTES) tooLarge(flag, e.path, bytes.byteLength, ASSET_MAX_BYTES);
      read.push({ kind: e.kind, name: basename(e.path), path: e.path, contentType: contentType!, bytes });
      continue;
    }
    const bytes = readFileFor(cwd, e.path, flag);
    if (bytes.byteLength > INLINE_MAX_BYTES) tooLarge(flag, e.path, bytes.byteLength);
    read.push({ kind: e.kind, name: basename(e.path), content: bytes.toString("utf8") });
  }
  refuseSecrets(read, extra);
  return read;
}

/** Stops with `gate-secret-detected` when an inline item holds a secret. Media bytes are not text, so they are not scanned. */
function refuseSecrets(read: ReadonlyArray<ReadEvidence>, extra: ExtraSecretRules | undefined): void {
  const nth = new Map<string, number>();
  const leaked: string[] = [];
  for (const e of read) {
    if (e.kind === "screenshot" || e.kind === "video") continue;
    const flag = e.kind === "text" ? "--evidence" : `--${e.kind}`;
    const n = (nth.get(flag) ?? 0) + 1;
    nth.set(flag, n);
    const rules = secretRulesIn(e, extra);
    if (rules.length > 0) leaked.push(`${flag} #${n} holds a secret (${rules.join(", ")})`);
  }
  stopOnSecrets(leaked);
}

/** The operator text a receipt carries, refused like its evidence. Runs before any error that quotes a flag, so none prints what this one withholds. */
export function refuseSecretFlags(flags: { readonly "--authorized"?: string | undefined; readonly "--reason"?: string | undefined; readonly "--why"?: string | undefined }, extra?: ExtraSecretRules): void {
  const leaked = Object.entries(flags).flatMap(([flag, text]) => {
    const rules = secretRulesIn(text, extra);
    return rules.length > 0 ? [`${flag} holds a secret (${rules.join(", ")})`] : [];
  });
  stopOnSecrets(leaked);
}

function stopOnSecrets(leaked: ReadonlyArray<string>): void {
  if (leaked.length > 0) usage(`${leaked.join("; ")}; no receipt was posted`, "Remove the secret from what is named above and re-run; this check cannot be overridden.", "gate-secret-detected");
}

/** What one receipt by `actor` vouches for: itself as a human on a human grant (excluding non-reviewer identities), and each independent report it reviewed itself. */
export function vouchedBy(
  actor: string,
  authorized: string | undefined,
  reports: ReadonlyArray<GateReviewReport>,
  actorInfo?: GateActor,
): KnownActors {
  return {
    reviewed: reports.flatMap((report) =>
      reviewReceiptBindingFailure(report, { actor, actor_info: actorInfo }) === null && independenceFailure(report) === null
        ? [{ actor: report.reviewer.actor, findings: report.findings }]
        : [],
    ),
    humans: isHumanGrant(authorized) && !isNonReviewerActor(actor) ? [actor] : [],
  };
}

export interface KnownActorsOptions {
  /** When supplied, prior review-report receipts vouch into `reviewed` only if their skill is registered. */
  readonly reviewSkills?: ReadonlyArray<string> | undefined;
  /** When supplied, prior review-report receipts vouch into `reviewed` only if their effort meets the bar. */
  readonly requiredEffort?: GateReviewEffort | undefined;
  /** When supplied, prior review-report receipts vouch into `reviewed` and `endorsed` only if `target.repo` matches (case-insensitive). */
  readonly expectedRepo?: string | undefined;
  /** When supplied, a passing receipt vouches into `humans` only when this predicate admits it (e.g. pre-cutover check). */
  readonly humanGrantAllowed?: ((receipt: GateReceipt) => boolean) | undefined;
}

const repoMatchesExpected = (reportRepo: string, expectedRepo: string | undefined): boolean =>
  isValidTargetRepo(reportRepo) &&
  (expectedRepo === undefined || (isValidTargetRepo(expectedRepo) && reportRepo.toLowerCase() === expectedRepo.toLowerCase()));

/**
 * The actors `issue`'s receipts vouch for on `gate`: each digest-verified review-report's reviewer,
 * with its findings, on a receipt for `gate` that independent reviewer recorded (satisfying any
 * supplied registered-skill / effort / repository bar); each passing human-grant receipt's actor;
 * and each refuted blocking/major finding backed by a server-stamped direct-root (`id === root_id`)
 * `review:endorse` `MandateStamp` on a passing independent `gate-receipt@v3` for `(issue, gate)`.
 */
export function knownActors(
  issue: string,
  gate: string,
  receipts: ReadonlyArray<GateReceipt>,
  also: KnownActors = { reviewed: [], humans: [] },
  opts?: KnownActorsOptions,
): KnownActors {
  const reviewed = [...also.reviewed];
  const humans = [...also.humans];
  const endorsed: EndorsedFinding[] = [...(also.endorsed ?? [])];
  for (const r of receipts) {
    if (r.issue !== issue) continue;
    const gateReports =
      r.gate === gate
        ? r.evidence.flatMap((e) => (isGateReviewReportEvidence(e) && reviewReportDigest(e.report, e.body) === e.sha256 ? [e.report] : []))
        : [];
    const repoBoundReports = gateReports.filter((report) => repoMatchesExpected(report.target.repo, opts?.expectedRepo));
    const eligibleReports = repoBoundReports.filter(
      (report) =>
        (opts?.reviewSkills === undefined || opts.reviewSkills.includes(report.reviewer.skill.name)) &&
        (opts?.requiredEffort === undefined || effortMeets(report.effort, opts.requiredEffort)),
    );
    const humanAuth =
      (r.verdict === "PASS" || r.verdict === "AMENDED") && (opts?.humanGrantAllowed === undefined || opts.humanGrantAllowed(r))
        ? r.authorized
        : undefined;
    const v = vouchedBy(r.actor, humanAuth, eligibleReports, r.actor_info);
    reviewed.push(...v.reviewed);
    humans.push(...v.humans);
    if (
      r.gate === gate &&
      r.schema === GATE_RECEIPT_SCHEMA_V3 &&
      (r.verdict === "PASS" || r.verdict === "AMENDED") &&
      r.mandate !== undefined
    ) {
      for (const report of repoBoundReports) {
        if (reviewReceiptBindingFailure(report, r) !== null || independenceFailure(report) !== null) continue;
        for (const f of report.findings) {
          if (f.status === "refuted" && hasValidMandateStamp(r, { scope: reviewEndorseScope(f.id, issue), issue, directRootOnly: true })) {
            endorsed.push({ finding: f, issue, stamp: r.mandate });
          }
        }
      }
    }
  }
  return { reviewed, humans, ...(endorsed.length > 0 ? { endorsed } : {}) };
}

/** The verdicts whose artifact `check` re-reads, so the only ones that carry a copy. */
const COPIED: ReadonlySet<GateVerdict> = new Set(["PASS", "AMENDED"]);

/** What became of a PASS/AMENDED artifact's copy. */
export type CopyOutcome = "carried" | "not-copied" | "empty" | "not-text" | "secret" | "too-large";

/** The bytes as text the secret scan can read, or null: not valid UTF-8, or holding a NUL. */
function scannable(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

function copyOfBytes(bytes: Uint8Array, copyable: boolean, extra: ExtraSecretRules | undefined): { readonly copy?: GateArtifactCopy; readonly copied: CopyOutcome; readonly secretRules: string[] } {
  const wanted = copyable && bytes.byteLength > 0;
  const text = wanted ? scannable(bytes) : null;
  const secretRules = text === null ? [] : secretRulesIn(text, extra);
  const encoded = text !== null && secretRules.length === 0 ? { encoding: "gzip+base64" as const, content: gzipSync(bytes).toString("base64"), bytes: bytes.byteLength } : undefined;
  const copied: CopyOutcome = !copyable
    ? "not-copied"
    : !wanted
      ? "empty"
      : text === null
        ? "not-text"
        : secretRules.length > 0
          ? "secret"
          : encoded!.content.length > COPY_MAX_BYTES
            ? "too-large"
            : "carried";
  return { ...(copied === "carried" ? { copy: encoded! } : {}), copied, secretRules };
}

/** The active posture's snapshot a receipt carries. */
function snapshotDoctrine(path: string, bytes: Buffer, extra: ExtraSecretRules | undefined): GateDoctrine {
  const posture = activePosture(readDoctrine(bytes.toString("utf8")));
  if (posture === undefined) return { path, sha256: sha256Hex(bytes) };
  const sectionBytes = Buffer.from(posture.section, "utf8");
  const { copy } = copyOfBytes(sectionBytes, true, extra);
  const hash = policyHash(posture);
  return {
    path,
    name: posture.name,
    posture: posture.slug,
    ...(hash !== null ? { policy_hash: hash } : {}),
    sha256: sha256Hex(sectionBytes),
    ...(copy !== undefined ? { copy } : {}),
  };
}

/** The gates store renders every receipt comment from the stored record; its contract still requires the `prose` string. */
const NO_PROSE = "";

interface PriorListing {
  readonly receipts: GateReceipt[];
  readonly receiptAt: ReadonlyMap<GateReceipt, string>;
  readonly mandateActive?: boolean | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly serverTime?: string | undefined;
}

/** The issue's prior decoded receipts, oldest first by UTC epoch ns, plus whether Mandate or prose cutover is active on the org; fails closed on invalid marker counts, undecodable rows, or unparseable timestamps. */
async function priorReceipts(run: WriteRun, issue: string): Promise<PriorListing> {
  const listing = unwrap(await timedStep(run, "the gateway receipt listing", () => retryRateLimited(() => listReceipts(run.ep, issue), run.retry)));
  assertValidListing(issue, listing.invalid, "derive or record against prior receipts fail-open", "running 'eris gate record'");
  const dated: { readonly receipt: GateReceipt; readonly at: string; readonly atNs: bigint; readonly idx: number }[] = [];
  for (const [idx, c] of listing.receipts.entries()) {
    const d = unwrap(decodeListedReceipt(c, issue));
    if (d.receipt.issue === issue) dated.push({ receipt: d.receipt, at: d.at, atNs: d.atNs, idx });
  }
  dated.sort((a, b) => (a.atNs < b.atNs ? -1 : a.atNs > b.atNs ? 1 : a.idx - b.idx));
  const receiptAt = new Map<GateReceipt, string>();
  for (const d of dated) receiptAt.set(d.receipt, d.at);
  return {
    receipts: dated.map((d) => d.receipt),
    receiptAt,
    mandateActive: listing.mandateActive,
    proseCutoverAt: listing.proseCutoverAt,
    serverTime: listing.serverTime,
  };
}

/** Local metadata for a `review:endorse` mandate accompanying `gate record --review-report`. */
export type MandateRecordEndorsement =
  | {
      readonly mode: "explicit";
      readonly finding: GateReviewFinding;
      readonly findingId: string;
      readonly scope: string;
    }
  | {
      readonly mode: "env";
      readonly resolveMandate: () => Redacted.Redacted<MandateHandle>;
      readonly finding: GateReviewFinding;
      readonly findingId: string;
      readonly scope: string;
    };

/** A receipt artifact read and located against HEAD before a slow change-impact diff runs. */
export interface PinnedArtifact {
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly located: GateArtifact;
  /** Checkout `recorded-at:` evidence pinned alongside the artifact before `changeImpact` runs. */
  readonly recordedAt?: Awaited<ReturnType<typeof recordedAtEvidence>> | undefined;
}

/** Validate `--why` (pre-scan size cap, raw secret check, sanitization, post-sanitization size & secret check). */
function validateWhy(why: string | undefined, extra?: ExtraSecretRules): string | undefined {
  if (why === undefined) return undefined;
  const rawWhyBytes = Buffer.byteLength(why);
  if (rawWhyBytes > INLINE_MAX_BYTES) tooLarge("--why", "(text)", rawWhyBytes);
  refuseSecretFlags({ "--why": why }, extra);
  const cleanedWhy = sanitizeWhy(why);
  if (cleanedWhy === "") usage("--why is empty", "Pass a non-empty reason (e.g. --why 'remediation round 2').");
  const line = `why: ${cleanedWhy}`;
  const whyBytes = Buffer.byteLength(line);
  if (whyBytes > INLINE_MAX_BYTES) tooLarge("--why", "(text)", whyBytes);
  const whySecrets = secretRulesIn(line, extra);
  if (whySecrets.length > 0) stopOnSecrets([`--why holds a secret (${whySecrets.join(", ")})`]);
  return line;
}

/** Validate gate, issue, actor, secret-bearing flags, reserved gate names, and blank grants before local I/O. */
export function validateRecordPreflight(
  input: {
    readonly gate: string;
    readonly issue: string;
    readonly actor: string;
    readonly authorized?: string | undefined;
    readonly reason?: string | undefined;
    readonly why?: string | undefined;
    readonly allowReservedGate?: boolean | undefined;
  },
  extra?: ExtraSecretRules,
): { readonly authorized: string | undefined; readonly explicitWhyLine: string | undefined } {
  validateTarget([input.gate], input.issue);
  validateActor(input.actor, extra);
  refuseSecretFlags({ "--authorized": input.authorized, "--reason": input.reason }, extra);
  const explicitWhyLine = validateWhy(input.why, extra);
  if (RESERVED_GATE.test(input.gate) && input.allowReservedGate !== true) {
    usage(
      `gate ${input.gate} is reserved: only the unlock decision records an unlocked-<action> announcement`,
      "Record the gate the bar names instead; the announcement is written when the unlock is decided.",
    );
  }
  // A grant is stored as written once trimmed; a blank one is no grant.
  const authorized = input.authorized?.trim();
  if (authorized !== undefined && isBlankGrant(authorized)) usage("--authorized is blank", "Name the grant: '<name> asked: <request>', or doctrine:<posture>.");
  return { authorized, explicitWhyLine };
}

/** Read, hash, and locate `artifact` against the current HEAD and origin. */
export async function pinArtifact(
  run: Pick<WriteRun, "g" | "cwd" | "progress">,
  artifact: string,
  opts?: { readonly gate?: string | undefined },
): Promise<PinnedArtifact> {
  const bytes = readFileFor(run.cwd, artifact, "--artifact");
  const sha256 = sha256Hex(bytes);
  const located = await timedStep(run, `git checks on ${artifact} (is it committed and pushed to origin)`, () =>
    locateArtifact(run.g, run.cwd, artifact, sha256),
  );
  const needsRecordedAt =
    located._tag === "git" ||
    opts?.gate === FINAL_GATES ||
    opts?.gate === DEFINE_FUTURE_GATE ||
    opts?.gate === SCOPE_GATE;
  const recordedAt = needsRecordedAt
    ? await recordedAtEvidence(
        run.g,
        located._tag === "git" ? dirname(realpathSync(resolve(run.cwd, artifact))) : run.cwd,
        located._tag === "git" ? located.commit : undefined,
      )
    : undefined;
  return { bytes, sha256, located, ...(recordedAt !== undefined ? { recordedAt } : {}) };
}

export interface RecordInput {
  readonly gate: string;
  readonly issue: string;
  /** Optional when `--review-report` is given (derived from the report's findings and actor binding). */
  readonly verdict?: GateVerdict | undefined;
  readonly artifact: string;
  /** Pre-read and HEAD-pinned artifact already checked before `changeImpact` ran. */
  readonly pinnedArtifact?: PinnedArtifact | undefined;
  readonly rubrics?: ReadonlyArray<string> | undefined;
  readonly doctrine?: string | undefined;
  /** The `--doctrine` bytes a grant check already judged, so the snapshot is of the same read. */
  readonly doctrineBytes?: Buffer | undefined;
  readonly impact?: GateUserImpact | undefined;
  readonly authorized?: string | undefined;
  readonly reason?: string | undefined;
  /** Optional explanation of why this receipt was recorded, appended as a `why: <reason>` text evidence entry. */
  readonly why?: string | undefined;
  readonly evidence: ReadonlyArray<EvidenceInput>;
  /** The ref an `understand-scope` receipt's crossed surfaces are measured from (`origin/main` when absent). */
  readonly base?: string | undefined;
  /** Pre-parsed `--review-report` files already validated by `resolveMandateRecord` (eliminates TOCTOU). */
  readonly parsedReports?: ReadonlyMap<string, ParsedGateReviewReport> | undefined;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  /** The comment id, when the caller keys the receipt itself (default: a fresh UUID). */
  readonly commentId?: string | undefined;
  /** Validated, redacted mandate handle for the store to spend one use and stamp Receipt v3. */
  readonly mandate?: Redacted.Redacted<MandateHandle> | undefined;
  /** The acceptance or surface unlock `mandate` covers, when it is not a skip or a `review:endorse`. */
  readonly mandateVerb?: ReceiptMandateVerb | undefined;
  /** Extracted `review:endorse` finding context when `mandate` accompanies `gate record --review-report`. */
  readonly mandateEndorsement?: MandateRecordEndorsement | undefined;
  /** Optional permalink noted on stderr and checked against the store's record hash. */
  readonly receiptLink?: ReceiptLink | null | undefined;
  /** Internal only: permits recording `unlocked-<action>` announcements from the unlock engine. */
  readonly allowReservedGate?: boolean | undefined;
  /** When true, request that the store record the receipt without posting a Linear receipt comment. */
  readonly noComment?: boolean | undefined;
}

export interface Recorded {
  readonly receipt: GateReceiptV2;
  readonly commentId: string;
  readonly recordSha256?: string | undefined;
  /** True when the receipt was sent with a mandate handle and stamped by the store as v3. */
  readonly mandateStamped?: true | undefined;
  /** Whether the store posted a Linear receipt comment, when the gateway reply reports it. */
  readonly commentPosted?: boolean | undefined;
  readonly copied: CopyOutcome;
  readonly secretRules: ReadonlyArray<string>;
  /** Artifact-derived evidence kinds owed by a passing receipt that are absent from `receipt.evidence`. */
  readonly owedLacking?: ReadonlyArray<EvidenceKind> | undefined;
  /** True when a PASS/AMENDED door-signoff was recorded over a file artifact (which `--unlock` rejects as stale-head). */
  readonly unboundDoorSignoff?: true | undefined;
  /** Where a `final-gates` receipt says it was recorded, and the `origin` names its pull request may go by when that is not known. */
  readonly recordedAt?: { readonly branch: string | undefined; readonly unsure: ReadonlyArray<string> } | undefined;
  readonly linkUrl?: string | undefined;
  readonly linkMismatch?: true | undefined;
}

/** The `unlocked-<action>` announcements are written by the unlock decision only, never by hand. */
const RESERVED_GATE = /^unlocked-/;
/** The gate a lock or its lift is recorded under, on the surface's ledger. */
export const SURFACE_LOCK_GATE = "surface-lock";

const PENDING_MANDATE_ULID = "00000000000000000000000000";

function pendingEndorsementOf(issue: string, endorsement: MandateRecordEndorsement): EndorsedFinding {
  return {
    finding: endorsement.finding,
    issue,
    stamp: {
      id: PENDING_MANDATE_ULID,
      use_id: PENDING_MANDATE_ULID,
      root_id: PENDING_MANDATE_ULID,
      scope: endorsement.scope,
      chain_digest: "A".repeat(43),
      attestation: "pending.pending.pending",
    },
  };
}

const textsOf = (read: ReadonlyArray<ReadEvidence>): string[] => read.flatMap((e) => (e.kind === "text" ? [e.content] : []));

const HARD_RULE_VALUES: ReadonlySet<string> = new Set(["foreign-deploy", "data-destroying-effect"]);

function extractSignoffEvidence(read: ReadonlyArray<ReadEvidence>, issue: string): { readonly door?: string | undefined; readonly hardRule?: string | undefined } {
  const lines = textsOf(read).flatMap((t) => t.split(/\r\n|\r|\n/));
  const doors = [...new Set(lines.filter((l) => l.startsWith("door: ")).map((l) => l.slice("door: ".length)))];
  const candidate = doors.length === 1 ? doors[0] : undefined;
  const door = candidate !== undefined && doorSignoffScope(candidate, issue) !== null ? candidate : undefined;
  const hardRuleLine = lines.find((l) => l.startsWith("hard-rule: ") && HARD_RULE_VALUES.has(l.slice("hard-rule: ".length)));
  const hardRule = hardRuleLine !== undefined ? hardRuleLine.slice("hard-rule: ".length) : undefined;
  return { ...(door !== undefined ? { door } : {}), ...(hardRule !== undefined ? { hardRule } : {}) };
}

type CutoverDoorTarget =
  | { readonly kind: "door-signoff"; readonly door?: string | undefined; readonly hardRule?: string | undefined }
  | { readonly kind: "self-named"; readonly door: string }
  | { readonly kind: "review-stale"; readonly door: string };

function cutoverDoorTarget(gate: string, verdict: GateVerdict, issue: string, read: ReadonlyArray<ReadEvidence>, hasReports: boolean): CutoverDoorTarget | null {
  if (!COPIED.has(verdict)) return null;
  if (gate === DOOR_SIGNOFF) return { kind: "door-signoff", ...extractSignoffEvidence(read, issue) };
  if (gate === SURFACE_WIDEN) return { kind: "self-named", door: SURFACE_WIDEN };
  if (gate === BLEED_REDUCING) return { kind: "self-named", door: BLEED_REDUCING };
  if (gate === REMEDIATE_GATE && verdict === "PASS") return { kind: "self-named", door: REMEDIATE_GATE };
  if (hasReports) {
    const staleDoor = `review-stale:${gate}`;
    const lines = textsOf(read).flatMap((t) => t.split(/\r\n|\r|\n/));
    if (lines.includes(`door: ${staleDoor}`)) return { kind: "review-stale", door: staleDoor };
  }
  return null;
}

/**
 * The targets `gate`'s latest passing receipt declares that `texts` neither names nor withdraws with
 * `replaces: none <reason>`. A superseded `replaces: none` is left behind: it spoke for an earlier
 * change, and carried onto this one it would clear a target nobody has judged.
 */
async function supersededReplaces(gate: string, texts: ReadonlyArray<string>, loadPrior: () => Promise<PriorListing>): Promise<string[]> {
  const given = parseReplacesLines(evidenceLines(texts));
  if (given.noneDeclared) return [];
  const prior = await loadPrior();
  return [...activeReplaces(prior.receipts.filter((r) => r.gate === gate), prior.receiptAt)].filter((target) => !given.targets.has(target));
}

/** Hash, snapshot, upload, and append one receipt. */
export async function recordGate(run: WriteRun, input: RecordInput): Promise<Recorded> {
  const { authorized, explicitWhyLine } = validateRecordPreflight(input, run.extraSecretRules);
  const artifactBytes = input.pinnedArtifact?.bytes ?? readFileFor(run.cwd, input.artifact, "--artifact");
  const artifactSha = input.pinnedArtifact?.sha256 ?? sha256Hex(artifactBytes);
  const located =
    input.pinnedArtifact?.located ??
    (await timedStep(run, `git checks on ${input.artifact} (is it committed and pushed to origin)`, () => locateArtifact(run.g, run.cwd, input.artifact, artifactSha)));
  const doctrine =
    input.doctrine === undefined
      ? undefined
      : {
          ...snapshotDoctrine(input.doctrine, input.doctrineBytes ?? readFileFor(run.cwd, input.doctrine, "--doctrine"), run.extraSecretRules),
          ...(input.doctrine === run.pulled?.doctrineFile ? run.pulled.resolution : {}),
        };
  const read = readEvidence(run.cwd, input.evidence, input.parsedReports, run.extraSecretRules);
  const reports = read.filter((e): e is Extract<ReadEvidence, { readonly kind: "review-report" }> => e.kind === "review-report");
  // A derived verdict judges each report as check will: bound to this record's actor, with the issue's known actors.
  const derive = reports.length > 0 && input.verdict === undefined;
  // One listing serves the derived verdict's known actors and the replaced targets to keep.
  let priorMemo: PriorListing | undefined;
  const loadPrior = async (): Promise<PriorListing> => (priorMemo ??= await priorReceipts(run, input.issue));
  let activeMandate = input.mandate;
  const endorsement = input.mandateEndorsement;
  let verdict: GateVerdict | undefined = input.verdict;
  if (derive || endorsement !== undefined) {
    const prior = await loadPrior();
    const mandateEnforced = proseCutoverState({
      mandateActive: prior.mandateActive,
      proseCutoverAt: prior.proseCutoverAt,
      serverTime: prior.serverTime,
      receiptCreatedAt: prior.receiptAt.values(),
      now: run.now,
    }).active;
    const recordingActor = { actor: input.actor, actor_info: input.actorInfo };
    const humanGrantAllowed =
      prior.proseCutoverAt === undefined
        ? undefined
        : (rcpt: GateReceipt) => {
            const at = prior.receiptAt.get(rcpt);
            return at !== undefined && !isAtOrAfterCutover(at, prior.proseCutoverAt);
          };
    const baseKnown = knownActors(
      input.issue,
      input.gate,
      prior.receipts,
      vouchedBy(
        input.actor,
        mandateEnforced || input.verdict === "BLOCKING" || input.verdict === "SKIPPED" ? undefined : authorized,
        reports.map((e) => e.report),
        input.actorInfo,
      ),
      { humanGrantAllowed },
    );
    if (endorsement !== undefined && endorsement.mode === "env") {
      // Do not validate or spend an ambient ERIS_MANDATE when the refutation already holds under the
      // gateway's mandate_active posture (e.g. second independent reviewer, prior direct-root stamp,
      // or a human-grant receipt when mandate_active is false/omitted).
      const alreadyEndorsed = reports.every((e) => deriveReviewPass(e.report, { issue: input.issue, known: baseKnown, mandateActive: mandateEnforced }).pass);
      if (!alreadyEndorsed) {
        const pendingKnown: KnownActors = { ...baseKnown, endorsed: [...(baseKnown.endorsed ?? []), pendingEndorsementOf(input.issue, endorsement)] };
        const wouldPass = reports.every(
          (e) => reviewReceiptBindingFailure(e.report, recordingActor) === null && deriveReviewPass(e.report, { issue: input.issue, known: pendingKnown, mandateActive: mandateEnforced }).pass,
        );
        if (wouldPass) activeMandate = endorsement.resolveMandate();
      }
    }
    const deriveKnown: KnownActors =
      activeMandate !== undefined && endorsement !== undefined
        ? { ...baseKnown, endorsed: [...(baseKnown.endorsed ?? []), pendingEndorsementOf(input.issue, endorsement)] }
        : baseKnown;
    const reportsPass = reports.every(
      (e) => reviewReceiptBindingFailure(e.report, recordingActor) === null && deriveReviewPass(e.report, { issue: input.issue, known: deriveKnown, mandateActive: mandateEnforced }).pass,
    );
    if (derive) verdict = reportsPass ? "PASS" : "BLOCKING";
    if (activeMandate !== undefined && endorsement !== undefined && (verdict === "BLOCKING" || !reportsPass)) {
      if (endorsement.mode === "explicit") {
        precondition(
          "mandate-act-unsupported",
          "review:endorse requires a passing review-report (independent reviewer in a fresh context matching the recording actor)",
          "Record as the independent reviewer session that produced the report, or record without --mandate.",
        );
      }
      activeMandate = undefined;
    }
  }
  if (verdict === undefined) {
    usage("gate record: missing --verdict", "Pass --verdict PASS|AMENDED|BLOCKING, or pass --review-report <file> to derive it.");
  }

  if (isFloorGate(input.gate) && COPIED.has(verdict)) {
    const kept = (await supersededReplaces(input.gate, textsOf(read), loadPrior)).map((target) => `replaces: ${target}`);
    if (kept.length > 0) {
      read.push(...readEvidence(run.cwd, kept.map((content): EvidenceInput => ({ kind: "text", content })), undefined, run.extraSecretRules));
      run.progress?.(`WARN gate record: kept ${kept.join(", ")} from the ${input.gate} receipt this one supersedes; pass --evidence "replaces: none <reason>" to withdraw`);
    }
  }

  const gap = COPIED.has(verdict) ? shapeGap(input.gate, textsOf(read), artifactBytes) : null;
  if (gap !== null) {
    return precondition(
      "gate-evidence-incomplete",
      `${input.gate} ${verdict}: 'eris gate check' would read this evidence as incomplete: ${gap}; nothing was recorded`,
      "Give each key its own line, in the artifact or as its own --evidence '<key>: <value>'; keys the artifact already carries need no --evidence.",
    );
  }

  if (input.mandateVerb !== undefined && verdict === "BLOCKING") {
    return precondition(
      "mandate-act-unsupported",
      `${input.mandateVerb} covers a passing record, and this review-report derives BLOCKING`,
      "Resolve the report's open findings and record it as its independent reviewer, or record without --mandate.",
    );
  }

  // A mandate's stamp signs the door, so prose beside it is context.
  if (input.gate === DOOR_SIGNOFF && COPIED.has(verdict) && activeMandate === undefined && !isHumanGrant(authorized)) {
    const { door, hardRule } = extractSignoffEvidence(read, input.issue);
    const cmds = doorSignoffMandateCommands({ gate: DOOR_SIGNOFF, issue: input.issue, door, verdict: verdict === "AMENDED" ? "AMENDED" : "PASS", hardRule });
    return precondition(
      "gate-door-signoff-unauthorized",
      `door-signoff ${verdict} requires a human --authorized grant or a passkey --mandate handle (${authorized === undefined ? "none given" : "the --authorized grant is not a human grant; doctrine: and repo: grants never sign a door"})`,
      `Request a direct-root passkey mandate and record with --mandate:\n` +
        `  ${cmds.requestCmd}\n` +
        `  ${cmds.recordCmd}\n` +
        `Or, before the org's prose cutover, pass a human grant: --authorized '<name> asked: <request>'. A doctrine: or repo: grant never signs a door.`,
    );
  }

  if (input.mandateVerb !== undefined && input.gate === SURFACE_WIDEN && located._tag !== "git") {
    return precondition(
      "gate-artifact-uncommitted",
      `--artifact ${input.artifact}: surface-widen needs a committed, pushed git file at HEAD (this path resolved to a file artifact, which 'eris gate check --unlock' rejects as stale-head)`,
      "Commit and push the widening note on the PR branch first, then record again:\n  git add <note> && git commit -m \"...\" && git push",
    );
  }

  if (input.gate === SCOPE_GATE && COPIED.has(verdict)) {
    const texts = read.flatMap((e) => (e.kind === "text" ? [e.content] : []));
    await timedStep(run, "the surfaces this change crosses", () => refuseMegaSlice({ g: run.g, cwd: run.cwd, base: input.base, texts, say: run.progress }));
  }

  let unboundDoorSignoff: true | undefined;
  if (input.gate === DOOR_SIGNOFF && located._tag !== "git" && COPIED.has(verdict)) {
    const unlockAction = UNLOCK_ACTIONS.find((a) =>
      read.some(
        (e) =>
          e.kind === "text" &&
          e.content
            .normalize("NFKC")
            .split(/\r\n|[\r\n\u2028\u2029]/)
            .some((l) => {
              const cleaned = l.replace(/[\p{Cf}\p{Cc}\u034F]/gu, "").trim();
              const m = /^door\s*:\s*(\S+)$/i.exec(cleaned);
              return m !== null && m[1]!.toLowerCase() === a;
            }),
      ),
    );
    if (unlockAction !== undefined) {
      return precondition(
        "gate-artifact-uncommitted",
        `--artifact ${input.artifact}: door-signoff for 'door: ${unlockAction}' needs a committed, pushed git file at HEAD (this path resolved to a file artifact, which 'eris gate check --unlock ${unlockAction}' rejects as stale-head)`,
        "Commit and push the sign-off note (or plan) on the PR branch first, then record again:\n  git add <note> && git commit -m \"...\" && git push",
      );
    }
    unboundDoorSignoff = true;
  }

  // Refuse prose-only writes on Mandate cutover gates before uploading assets or posting a useless receipt
  // that `eris gate check` and `--unlock` would immediately reject as `prose-grant-retired`.
  if (COPIED.has(verdict) && activeMandate === undefined) {
    const passVerdict: "PASS" | "AMENDED" = verdict === "AMENDED" ? "AMENDED" : "PASS";
    const cutoverDoor = cutoverDoorTarget(input.gate, verdict, input.issue, read, reports.length > 0);
    if (cutoverDoor !== null) {
      const prior = await loadPrior();
      const cutover = proseCutoverState({
        mandateActive: prior.mandateActive,
        proseCutoverAt: prior.proseCutoverAt,
        serverTime: prior.serverTime,
        receiptCreatedAt: prior.receiptAt.values(),
        now: run.now,
      });
      if (cutover.active) {
        const cmds = doorSignoffMandateCommands({
          gate: input.gate,
          issue: input.issue,
          door: cutoverDoor.door,
          verdict: passVerdict,
          hardRule: cutoverDoor.kind === "door-signoff" ? cutoverDoor.hardRule : undefined,
          reviewReport: cutoverDoor.kind === "review-stale",
        });
        const why =
          cutover.reason === "mandate-active"
            ? `${input.gate} ${verdict} on ${input.issue}: Mandate is active on this org, so prose-only --authorized grants are retired (prose-grant-retired); recording without --mandate would write a receipt that 'eris gate check' rejects`
            : cutover.reason === "server-time-missing"
              ? `${input.gate} ${verdict} on ${input.issue}: cannot verify server time against prose_cutover_at ${cutover.cutoverAt}; recording without --mandate fails closed rather than writing a receipt that 'eris gate check' rejects as prose-grant-retired`
              : `${input.gate} ${verdict} on ${input.issue}: prose grants retired at ${cutover.cutoverAt} on this org (prose-grant-retired); recording without --mandate would write a receipt that 'eris gate check' rejects`;
        const multiNote =
          cutoverDoor.kind === "door-signoff" && cutoverDoor.door === undefined
            ? "\nPass one --evidence 'door: <door>' per receipt; each door requires its own direct-root passkey mandate."
            : "";
        return precondition(
          "gate-door-signoff-unauthorized",
          why,
          `Request a direct-root passkey mandate covering ${cmds.scope}, then record with --mandate:\n` +
            `  ${cmds.requestCmd}\n` +
            `  ${cmds.recordCmd}${multiNote}`,
        );
      }
    } else if (input.impact !== undefined && input.impact !== "U3" && isHumanGrant(authorized)) {
      const prior = await loadPrior();
      const cutover = proseCutoverState({
        mandateActive: prior.mandateActive,
        proseCutoverAt: prior.proseCutoverAt,
        serverTime: prior.serverTime,
        receiptCreatedAt: prior.receiptAt.values(),
        now: run.now,
      });
      if (cutover.active) {
        const hasFloorWaiver = evidenceLines(textsOf(read).flatMap((t) => t.split(/\r\n|\r|\n/))).some((l) => /^impact-floor-waived:/i.test(l));
        const priorCls = effectiveClass(prior.receipts, {
          issue: input.issue,
          receiptAt: prior.receiptAt,
          proseCutoverAt: prior.proseCutoverAt,
          requireMandate: prior.mandateActive === true,
        }).cls;
        const lowersGuarded =
          (priorCls === "U2" || priorCls === "U3") && GATE_USER_IMPACTS.indexOf(input.impact) < GATE_USER_IMPACTS.indexOf(priorCls);
        if (hasFloorWaiver || lowersGuarded) {
          const cmds = lowerImpactMandateCommands({ gate: input.gate, issue: input.issue, impact: input.impact, verdict: passVerdict });
          const why =
            cutover.reason === "mandate-active"
              ? `${input.gate} ${verdict} on ${input.issue}: Mandate is active on this org, so prose-only --authorized grants cannot lower user-impact to ${input.impact} (prose-grant-retired)`
              : cutover.reason === "server-time-missing"
                ? `${input.gate} ${verdict} on ${input.issue}: cannot verify server time against prose_cutover_at ${cutover.cutoverAt}; lowering user-impact to ${input.impact} without --mandate fails closed`
                : `${input.gate} ${verdict} on ${input.issue}: prose grants retired at ${cutover.cutoverAt} on this org (prose-grant-retired); lowering user-impact to ${input.impact} requires a gate:lower_impact mandate`;
          return precondition(
            "gate-impact-below-floor",
            why,
            `Request a mandate covering ${cmds.scope}, then record with --mandate:\n  ${cmds.requestCmd}\n  ${cmds.recordCmd}`,
          );
        }
      }
    }
  }

  // Scanned before the first upload, so a scan that cannot run sends nothing.
  const { copy: encoded, copied, secretRules } = copyOfBytes(artifactBytes, COPIED.has(verdict), run.extraSecretRules);
  const evidence: GateEvidence[] = [];
  for (const e of read) {
    if (e.kind === "review-report") {
      evidence.push({
        kind: "review-report",
        name: e.name,
        report: e.report,
        ...(e.body !== "" ? { body: e.body } : {}),
        sha256: reviewReportDigest(e.report, e.body),
      });
      continue;
    }
    if ("content" in e) {
      // Strip caller-supplied `recorded-at:` lines so provenance can never be forged (especially when `recordedAtEvidence` returns null).
      if (e.kind === "text" && /^\s*recorded-at:/i.test(e.content)) continue;
      evidence.push({ ...e, sha256: sha256Hex(e.content) });
      continue;
    }
    const stored = unwrap(await timedStep(run, `the asset upload of ${e.name} (${e.bytes.byteLength} bytes)`, () => uploadAsset(run.ep, { name: e.name, contentType: e.contentType, bytes: e.bytes })));
    const sha256 = sha256Hex(e.bytes);
    if (stored.sha256 !== sha256 || stored.bytes !== e.bytes.byteLength) {
      stop({
        slug: "gate-contract-mismatch",
        what: `--${e.kind} ${e.path}: the store recorded ${stored.bytes} bytes (sha256 ${stored.sha256.slice(0, 12)}), not the file's ${e.bytes.byteLength} (sha256 ${sha256.slice(0, 12)}); no comment was posted`,
        fix: "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.",
        docs: "docs/ERRORS.md#gate-contract-mismatch",
        exit: 3,
      });
    }
    evidence.push({ kind: e.kind, name: e.name, content_type: e.contentType, bytes: e.bytes.byteLength, sha256, asset_url: stored.assetUrl });
  }

  const owedLacking = COPIED.has(verdict) ? unmet(owedBy(input.gate, artifactBytes), evidence) : [];
  const artifact = encoded !== undefined ? { ...located, copy: encoded } : located;
  // A diff too large to carry, or one the secret scan withheld, is bound to git instead: check re-derives it from the recorded base and head (the line names a repo and two shas, no diff bytes).
  const rebuild = (copied === "too-large" || copied === "secret") && located._tag === "file" ? await timedStep(run, "the diff rebuild evidence", () => rebuildEvidence(run.g, run.cwd, input.artifact, artifactSha)) : null;
  if (rebuild !== null) evidence.push({ kind: "text", content: rebuild, sha256: sha256Hex(rebuild) });
  // Which branch and commit the gate ran on: `final-gates` uses it in `check.ts` `sliceGap`, and a file-backed
  // `define-future` or `understand-scope` (e.g. a note under `<git-dir>/eris/`) carries it so `unlock.ts` can verify PR provenance.
  const wantsRecordedAt =
    input.gate === FINAL_GATES || ((input.gate === DEFINE_FUTURE_GATE || input.gate === SCOPE_GATE) && located._tag === "file");
  const recordedAt = wantsRecordedAt
    ? input.pinnedArtifact?.recordedAt !== undefined
      ? input.pinnedArtifact.recordedAt
      : await recordedAtEvidence(run.g, located._tag === "git" ? dirname(realpathSync(resolve(run.cwd, input.artifact))) : run.cwd)
    : null;
  // The names alone: beside the commit's sha, a repo named for a vendor reads as that vendor's key.
  if (recordedAt !== null && [recordedAt.branch, recordedAt.pushed].some((name) => secretRulesIn(name, run.extraSecretRules).length > 0)) stopOnSecrets(["the branch name holds a secret"]);
  if (recordedAt !== null) evidence.push({ kind: "text", content: recordedAt.line, sha256: sha256Hex(recordedAt.line) });
  if (explicitWhyLine !== undefined) {
    evidence.push({ kind: "text", content: explicitWhyLine, sha256: sha256Hex(explicitWhyLine) });
  } else if (
    verdict !== "SKIPPED" &&
    input.allowReservedGate !== true &&
    input.gate !== SURFACE_LOCK_GATE &&
    input.reason === undefined &&
    !evidenceLines(textsOf(read)).some((l) => /^why:\s*\S/i.test(l))
  ) {
    // Auto-infer `why: main-merge (<12-hex>)` only when HEAD is a merge commit (2+ parents) AND
    // the issue already has an earlier receipt for this gate. Check git first so non-merge commits
    // make no extra receipt listing call; fail open if either check cannot determine it.
    let mergeSha: string | null = null;
    try {
      const headDir = located._tag === "git" ? dirname(realpathSync(resolve(run.cwd, input.artifact))) : run.cwd;
      mergeSha = await mergeCommitHead(run.g, headDir);
    } catch {
      mergeSha = null;
    }
    if (mergeSha !== null) {
      let hasPriorForGate = false;
      try {
        const prior = priorMemo ?? (await priorReceipts(run, input.issue));
        hasPriorForGate = prior.receipts.some((r) => r.gate === input.gate);
      } catch {
        hasPriorForGate = false;
      }
      if (hasPriorForGate) {
        const inferredWhy = `why: main-merge (${mergeSha})`;
        evidence.push({ kind: "text", content: inferredWhy, sha256: sha256Hex(inferredWhy) });
      }
    }
  }
  const [firstRubric, ...moreRubrics] = input.rubrics ?? [];
  const receipt: GateReceiptV2 = {
    schema: GATE_RECEIPT_SCHEMA,
    gate: input.gate,
    issue: input.issue,
    verdict,
    artifact,
    ...(firstRubric !== undefined ? { rubrics: [firstRubric, ...moreRubrics] as const } : {}),
    ...(doctrine !== undefined ? { doctrine } : {}),
    ...(input.impact !== undefined ? { user_impact: input.impact } : {}),
    ...(authorized !== undefined ? { authorized } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    actor: input.actor,
    ...(input.actorInfo !== undefined ? { actor_info: input.actorInfo } : {}),
    evidence,
    recorded_at: run.now.toISOString(),
  };
  const sha = sha256Hex(JSON.stringify(receipt));
  const commentId = input.commentId ?? randomUUID();
  const comment = unwrap(
    await timedStep(run, input.noComment === true ? "the gateway to store the receipt" : "the gateway to store the receipt and post its Linear comment", () =>
      retryRateLimited(
        () =>
          appendReceipt(run.ep, {
            commentId,
            issue: input.issue,
            receipt,
            prose: NO_PROSE,
            ...(activeMandate !== undefined ? { mandateHandle: activeMandate } : {}),
            ...(input.noComment === true ? { noComment: true } : {}),
          }),
        run.retry,
      ),
    ),
  );
  const recordSha = comment.recordSha256;
  // The store stamps a mandate use into a v3 record whose hash differs from the v2 sent; a missing,
  // empty, non-64-hex, or v2-equal hash (case-insensitive) means it did not confirm a v3 stamp.
  if (activeMandate !== undefined && (recordSha === undefined || !SHA256_HEX.test(recordSha) || recordSha.toLowerCase() === sha.toLowerCase())) {
    mandateNotStamped(comment.id, authorized !== undefined, verdict, input.mandateVerb);
  }
  // A mandate-stamped receipt is stored as v3 under `recordSha`, not the submitted v2 `sha`.
  const linkSha = activeMandate !== undefined && recordSha !== undefined && SHA256_HEX.test(recordSha) ? recordSha : sha;
  const linkUrl = input.receiptLink != null ? input.receiptLink.url(linkSha) : undefined;
  const linkMismatch = activeMandate === undefined && linkUrl !== undefined && recordSha !== undefined && recordSha !== sha ? (true as const) : undefined;
  return {
    receipt,
    commentId: comment.id,
    recordSha256: comment.recordSha256,
    ...(activeMandate !== undefined ? { mandateStamped: true as const } : {}),
    ...(comment.commentPosted !== undefined ? { commentPosted: comment.commentPosted } : {}),
    copied,
    secretRules,
    ...(owedLacking.length > 0 ? { owedLacking } : {}),
    ...(unboundDoorSignoff !== undefined ? { unboundDoorSignoff } : {}),
    ...(recordedAt !== null ? { recordedAt: { branch: recordedAt.branch, unsure: recordedAt.unsure } } : {}),
    ...(linkUrl !== undefined ? { linkUrl } : {}),
    ...(linkMismatch !== undefined ? { linkMismatch } : {}),
  };
}

/** A mandate receipt the store kept as an unstamped v2: the mandate granted nothing. */
function mandateNotStamped(commentId: string, proseGrant: boolean, verdict: GateVerdict, acceptance?: ReceiptMandateVerb): never {
  if (verdict === "SKIPPED") {
    const judged = proseGrant
      ? "'eris gate check' judges it by its --authorized grant alone"
      : "it carries no grant, and 'eris gate check' reads it unauthorized-skip";
    return precondition(
      "mandate-not-stamped",
      `the gate receipt store kept comment ${commentId} without a mandate stamp, so the mandate granted nothing: ${judged}`,
      "The gateway does not stamp Receipt v3 yet: record the skip with --authorized, or re-run once the gateway stamps mandates.",
    );
  }
  if (acceptance !== undefined) {
    return precondition(
      "mandate-not-stamped",
      `the gate receipt store kept comment ${commentId} without a mandate stamp, so the ${acceptance} mandate granted nothing: 'eris gate check' judges it by ${proseGrant ? "its --authorized grant alone" : "no grant at all"}`,
      `The gateway does not stamp Receipt v3 for ${acceptance} yet: re-run once the gateway stamps mandates.`,
    );
  }
  return precondition(
    "mandate-not-stamped",
    `the gate receipt store kept comment ${commentId} without a mandate stamp, so the review:endorse mandate granted nothing: 'eris gate check' judges its review-report without a mandate endorsement`,
    "The gateway does not stamp Receipt v3 for review:endorse yet: re-run once the gateway stamps mandates.",
  );
}

export interface SkipInput {
  readonly gate: string;
  readonly issue: string;
  readonly artifact: string;
  readonly reason: string;
  /** A human grant (`'<name> asked: <request>'`), `doctrine:<posture>`, or `repo:no-eris-yaml`. */
  readonly authorized?: string | undefined;
  readonly doctrine?: string | undefined;
  readonly impact?: GateUserImpact | undefined;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  /** Validated, redacted mandate handle: the store spends one use and stamps v3, so `authorized` becomes optional context. */
  readonly mandate?: Redacted.Redacted<MandateHandle> | undefined;
  /** Optional permalink noted on stderr and checked against the store's record hash. */
  readonly receiptLink?: ReceiptLink | null | undefined;
}

function unauthorized(what: string, fix: string): never {
  return precondition("gate-skip-unauthorized", what, fix);
}

const HUMAN_GRANT = "--authorized '<name> asked: <request>'";

/** A `--reason` shorter than this names nothing a reviewer can check (`x`, `doctrine`). */
const MIN_REASON = 12;

/** The fix for a refused doctrine grant: the exact flags the active posture accepts for `gate`, else run it or ask a human. */
function grantFix(read: DoctrineRead, file: string, gate: string): string {
  const active = read.active;
  if (active !== null && doctrineSkipBlocker(read, active, gate) === null) {
    const quoted = /^[A-Za-z0-9_./:~-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`;
    return `The active posture turns ${gate} off; skip on its grant: --authorized ${DOCTRINE_GRANT}${active} --doctrine ${quoted}.`;
  }
  return `Run the gate, or skip it on a human grant (${HUMAN_GRANT}).`;
}

/** A doctrine-shaped grant, judged against the `--doctrine` bytes; returns those bytes so the snapshot is of the same read. */
function checkDoctrineGrant(run: WriteRun, input: SkipInput, grant: string): Buffer {
  const posture = doctrineGrantPosture(grant);
  if (input.doctrine === undefined) {
    return unauthorized(
      `--authorized ${grant}: a doctrine grant needs --doctrine <file>`,
      posture === null ? `Spell it --authorized doctrine:<posture> --doctrine <file>, or use a human grant (${HUMAN_GRANT}).` : "Pass the doctrine file whose posture turns the gate off.",
    );
  }
  const bytes = readFileFor(run.cwd, input.doctrine, "--doctrine");
  const read = readDoctrine(bytes.toString("utf8"));
  const judged = `(doctrine sha256 ${sha256Hex(bytes).slice(0, 12)})`;
  if (posture === null) unauthorized(`--authorized ${grant}: reads as a doctrine grant but is not doctrine:<posture> ${judged}`, grantFix(read, input.doctrine, input.gate));
  const why = doctrineSkipBlocker(read, posture!, input.gate);
  if (why !== null) unauthorized(`--authorized ${grant}: ${input.doctrine} does not pre-authorize skipping ${input.gate}: ${why} ${judged}`, grantFix(read, input.doctrine, input.gate));
  return bytes;
}

/** A repo-shaped grant holds only as `repo:no-eris-yaml` on `define-future` in a checkout with no root `eris.yaml`. */
async function checkRepoGrant(run: WriteRun, input: SkipInput, grant: string): Promise<void> {
  if (grant !== NO_ERIS_YAML_GRANT) {
    unauthorized(
      `--authorized ${grant}: reads as a repo grant but is not ${NO_ERIS_YAML_GRANT}`,
      `Spell it --authorized ${NO_ERIS_YAML_GRANT} (for ${DEFINE_FUTURE_GATE} when the repo root has no eris.yaml), or use a human grant (${HUMAN_GRANT}).`,
    );
  }
  const top = await repoRoot(run.g, run.cwd);
  const why = noErisYamlSkipBlocker(top !== null ? [top] : [], input.gate);
  if (why !== null) unauthorized(`--authorized ${grant}: does not pre-authorize skipping ${input.gate}: ${why}`, `Run ${input.gate}, or skip it on a human grant (${HUMAN_GRANT}).`);
}

/** Writes a SKIPPED receipt carrying why, on whose grant, and who recorded it. */
export async function skipGate(run: WriteRun, input: SkipInput): Promise<Recorded> {
  validateTarget([input.gate], input.issue);
  validateActor(input.actor, run.extraSecretRules);
  refuseSecretFlags({ "--authorized": input.authorized, "--reason": input.reason }, run.extraSecretRules);
  const reason = input.reason.trim();
  if (reason === "") usage("--reason is blank", "Say why the gate is not run.");
  if (reason.length < MIN_REASON) usage(`--reason ${JSON.stringify(reason)}: under ${MIN_REASON} characters`, "Say why the gate is not run, in words a reviewer can check.");
  if (input.authorized === undefined && input.mandate === undefined) {
    usage("gate skip: missing --authorized", "A skip names the grant behind it: --authorized '<name> asked: <request>', doctrine:<posture>, or --mandate <mnd_ handle>.");
  }
  const grant = input.authorized?.trim();
  if (grant !== undefined && isBlankGrant(grant)) usage("--authorized is blank", "Name the grant: '<name> asked: <request>', or doctrine:<posture>.");
  // Beside a mandate, a prose grant is context: the stamp authorizes, so it is not judged here.
  const judged = input.mandate === undefined ? grant : undefined;
  const doctrineBytes = judged !== undefined && doctrineShaped(judged) ? checkDoctrineGrant(run, input, judged) : undefined;
  if (judged !== undefined && repoGrantShaped(judged)) await checkRepoGrant(run, input, judged);
  return recordGate(run, {
    gate: input.gate,
    issue: input.issue,
    verdict: "SKIPPED",
    artifact: input.artifact,
    doctrine: input.doctrine,
    ...(doctrineBytes !== undefined ? { doctrineBytes } : {}),
    impact: input.impact,
    authorized: grant,
    reason: input.reason,
    evidence: [],
    actor: input.actor,
    ...(input.actorInfo !== undefined ? { actorInfo: input.actorInfo } : {}),
    ...(input.mandate !== undefined ? { mandate: input.mandate } : {}),
    ...(input.receiptLink !== undefined ? { receiptLink: input.receiptLink } : {}),
  });
}
