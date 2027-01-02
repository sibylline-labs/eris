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
import type * as Redacted from "effect/Redacted";
import { type GateActor, type GateArtifact, type GateInlineKind, type GateMediaKind, type GateReceipt, type GateReceiptV2, type GateReviewEffort, type GateReviewFinding, type GateReviewReport, type GatesEndpoint, type GateUserImpact, type GateVerdict, type KnownActors, type MandateHandle, type ParsedGateReviewReport, type RetryOpts } from "../../packages/gates-contract/src/index";
import { type ExtraSecretRules } from "../../packages/outbound-scan/src/index";
import { recordedAtEvidence } from "./artifact";
import { type EvidenceKind } from "./burden";
import { type Git } from "./git";
import type { PulledTree, ReceiptLink } from "./index";
import { type ReceiptMandateVerb } from "./mandate";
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
export declare const SLOW_STEP_MS = 5000;
/** Runs `fn`; when it outlasts `SLOW_STEP_MS`, says what it is waiting on, then how long it took. Quiet for a fast step. */
export declare function timedStep<A>(run: Pick<WriteRun, "progress">, label: string, fn: () => Promise<A>, slowMs?: number): Promise<A>;
/** Collapse a `--why` value to a single clean line: strip ANSI escapes, replace line breaks/control/format chars with spaces, collapse whitespace, and trim. */
export declare function sanitizeWhy(raw: string): string;
/** Gate names and issue keys are checked before anything is hashed or sent. */
export declare function validateTarget(gates: ReadonlyArray<string>, issue: string): void;
/** A file's bytes, or `gate-file-unreadable` naming the path (never its bytes). */
export declare function readFileFor(cwd: string, path: string, flag: string): Buffer;
/** One `--evidence`/`--log`/... value: inline text, or a file of a kind. */
export type EvidenceInput = {
    readonly kind: "text";
    readonly content: string;
    readonly name?: string | undefined;
} | {
    readonly kind: Exclude<GateInlineKind, "text"> | GateMediaKind | "review-report";
    readonly path: string;
};
/** Reads and strictly parses one `--review-report` file, failing with `gate-file-unreadable` or `gate-review-report-invalid`. */
export declare function readReviewReportFile(cwd: string, path: string): ParsedGateReviewReport;
/** The operator text a receipt carries, refused like its evidence. Runs before any error that quotes a flag, so none prints what this one withholds. */
export declare function refuseSecretFlags(flags: {
    readonly "--authorized"?: string | undefined;
    readonly "--reason"?: string | undefined;
    readonly "--why"?: string | undefined;
}, extra?: ExtraSecretRules): void;
/** What one receipt by `actor` vouches for: itself as a human on a human grant (excluding non-reviewer identities), and each independent report it reviewed itself. */
export declare function vouchedBy(actor: string, authorized: string | undefined, reports: ReadonlyArray<GateReviewReport>, actorInfo?: GateActor): KnownActors;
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
/**
 * The actors `issue`'s receipts vouch for on `gate`: each digest-verified review-report's reviewer,
 * with its findings, on a receipt for `gate` that independent reviewer recorded (satisfying any
 * supplied registered-skill / effort / repository bar); each passing human-grant receipt's actor;
 * and each refuted blocking/major finding backed by a server-stamped direct-root (`id === root_id`)
 * `review:endorse` `MandateStamp` on a passing independent `gate-receipt@v3` for `(issue, gate)`.
 */
export declare function knownActors(issue: string, gate: string, receipts: ReadonlyArray<GateReceipt>, also?: KnownActors, opts?: KnownActorsOptions): KnownActors;
/** What became of a PASS/AMENDED artifact's copy. */
export type CopyOutcome = "carried" | "not-copied" | "empty" | "not-text" | "secret" | "too-large";
/** Local metadata for a `review:endorse` mandate accompanying `gate record --review-report`. */
export type MandateRecordEndorsement = {
    readonly mode: "explicit";
    readonly finding: GateReviewFinding;
    readonly findingId: string;
    readonly scope: string;
} | {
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
/** Validate gate, issue, actor, secret-bearing flags, reserved gate names, and blank grants before local I/O. */
export declare function validateRecordPreflight(input: {
    readonly gate: string;
    readonly issue: string;
    readonly actor: string;
    readonly authorized?: string | undefined;
    readonly reason?: string | undefined;
    readonly why?: string | undefined;
    readonly allowReservedGate?: boolean | undefined;
}, extra?: ExtraSecretRules): {
    readonly authorized: string | undefined;
    readonly explicitWhyLine: string | undefined;
};
/** Read, hash, and locate `artifact` against the current HEAD and origin. */
export declare function pinArtifact(run: Pick<WriteRun, "g" | "cwd" | "progress">, artifact: string, opts?: {
    readonly gate?: string | undefined;
}): Promise<PinnedArtifact>;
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
    readonly recordedAt?: {
        readonly branch: string | undefined;
        readonly unsure: ReadonlyArray<string>;
    } | undefined;
    readonly linkUrl?: string | undefined;
    readonly linkMismatch?: true | undefined;
}
/** The gate a lock or its lift is recorded under, on the surface's ledger. */
export declare const SURFACE_LOCK_GATE = "surface-lock";
/** Hash, snapshot, upload, and append one receipt. */
export declare function recordGate(run: WriteRun, input: RecordInput): Promise<Recorded>;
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
/** Writes a SKIPPED receipt carrying why, on whose grant, and who recorded it. */
export declare function skipGate(run: WriteRun, input: SkipInput): Promise<Recorded>;
