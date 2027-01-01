/**
 * check.ts — `eris gate check`: read the issue's receipts and judge each named gate by its latest
 * receipt, by the server's `created_at` (never the local clock; a tie goes to the later row):
 *
 *   no receipt                                   → missing           (fails)
 *   an evidence digest that does not hold        → bad-digest        (fails)
 *   review-report evidence                       → blocking (public default with no reviews seam), or judged via reviews (blocking / drift / review-stale / pass)
 *   BLOCKING                                     → blocking          (fails)
 *   SKIPPED stamped with a mandate (v3)          → skipped when `mandate.scope` matches `gate:skip` for `(gate, issue)` or a covering role mandate bound to `issue`, else `unauthorized-skip` (fails)
 *   SKIPPED created at or after the org's prose cutover, not v3-stamped and not `repo:no-eris-yaml`
 *                                                → unauthorized-skip (fails)
 *   SKIPPED on a `doctrine:<posture>` grant      → skipped, or doctrine-stale when the posture no longer bears it out
 *   SKIPPED on `repo:no-eris-yaml`               → skipped, or doctrine-stale once the repo gains an eris.yaml
 *   SKIPPED on another grant (or a v1 doctrine skip) → skipped
 *   SKIPPED with no grant                        → unauthorized-skip (fails)
 *   PASS/AMENDED, artifact not found anywhere    → unresolved        (fails)
 *   PASS/AMENDED, artifact re-hashed differently → drift             (fails)
 *   PASS/AMENDED, same sha256                    → pass
 *   a `final-gates` pass recorded on another branch, or at a commit not the checked branch's own
 *                                                → other-branch      (fails, `sliceGap`)
 *
 * The live artifact decides when it can be read; only when it is unresolved or gone does a stored
 * copy answer (the receipt's own, else the store's under its sha256), and only when its bytes re-hash.
 *
 * Then, in order: forbidden gates (`absent`/`forbidden`), the `burden` line, `first-contact` for a
 * declared ingress (owed when `deployed` is checked, `deferred` at a floor gate: a real delivery needs
 * a deploy, so a pre-merge check can never owe one), the user-impact floor (each requirement as a row,
 * then `@floor`, then `@door` with its rung, all after an `@impact` row when the build reads the
 * change's external doors), `@remediate` when the issue has a remediation receipt
 * (`ok`, `pending`, `violated`, or `hand-off`), and `@asks` for a terminal gate. Any failing row fails
 * the check with one `gate-check-failed` block.
 *
 * With `applyModes` (`--profile`) each gate's mode comes from the active posture, raised by its
 * `profile_gates` for that profile (a doctrine skip of a raised gate reads `doctrine-stale`): an `off` gate with
 * no receipt (or a doctrine-stale one) gets a doctrine SKIPPED written by `skipGate` (past the org's
 * prose cutover it reads skipped from the org policy and nothing is written), a `once-at-end`
 * gate reads `deferred` until `final-gates` is checked, and `define-future` with no receipt in a repo
 * with no root eris.yaml gets a `repo:no-eris-yaml` SKIPPED. On a tier-1 change (tier-one.ts) `off` turns
 * neither `plan-review` nor `adversarial-review` off: with no receipt it reads `missing`, and a doctrine skip
 * already recorded reads `doctrine-stale`; a profile that checks `final-gates` owes `plan-review` even when it
 * does not list it, once the change touches a registered surface. `readOnly` (`--dry-run`) prints those
 * skips and writes nothing.
 *
 * The store's reads lag its writes: `expect` names comment ids that must all be in the listing check
 * evaluates, re-read on `expectDelaysMs`, else `gate-receipt-unseen`.
 */
import { type AskRow, type AssetDigest, type DoctrineRead, type GateArtifact, type GateArtifactCopy, type GateEvidence, type GateReceipt, type GateReviewEffort, type GateReviewFinding, type GateReviewReport, type GateReviewReportEvidence, type GatesEndpoint, type ListedReceipt, type ReceiptListingRead, type ReviewHeadSource, type RetryOpts } from "../../packages/gates-contract/src/index";
import { type BurdenRubric } from "./burden";
import { type Git } from "./git";
import type { GateDefaults, GateReviews, Grandfathered, PulledTree } from "./index";
import { type Landing } from "./landing";
import { type DoorLadder } from "./ladder";
import { type SurfaceBar } from "./remediate";
import type { Crossed } from "./surfaces";
export type GateStatus = "missing" | "bad-digest" | "blocking" | "unresolved" | "drift" | "other-branch" | "pass" | "incomplete" | "skipped" | "unauthorized-skip" | "doctrine-stale" | "review-stale" | "deferred" | "forbidden" | "absent";
/** The gates that end a run: checking one also refuses an open blocking ask and a held one. */
export declare const TERMINAL_GATES: ReadonlyArray<string>;
/** About 31 s across 8 reads: the store's observed read lag is seconds to about a minute. */
export declare const EXPECT_RETRY_DELAYS_MS: ReadonlyArray<number>;
export interface CheckInput {
    readonly ep: GatesEndpoint;
    readonly issue: string;
    readonly gates: ReadonlyArray<string>;
    readonly forbid?: ReadonlyArray<string> | undefined;
    readonly cwd: string;
    readonly g: Git;
    readonly out: (line: string) => void;
    readonly warn: (line: string) => void;
    readonly expect?: ReadonlyArray<string> | undefined;
    readonly expectDelaysMs?: ReadonlyArray<number> | undefined;
    /** Append each gate row's matched receipt comment id (or `-`) as a 4th TSV column (`--ids`). */
    readonly ids?: boolean | undefined;
    /** Pre-fetched receipt listing, when the caller already read it (avoids a duplicate GET in `gate ci`). */
    readonly listing?: ReceiptListingRead | undefined;
    readonly sleep: (ms: number) => Promise<void>;
    /** The 429 policy of the receipt reads. */
    readonly readRetry: RetryOpts;
    /** The 429 policy of a doctrine skip's write. */
    readonly writeRetry: RetryOpts;
    /** The tree `doctrine` came from, so a doctrine skip records its scope. */
    readonly pulled?: PulledTree | null | undefined;
    /** The build's own secret rules, for the scan of a doctrine skip's write. */
    readonly extraSecretRules?: GateDefaults["extraSecretRules"] | undefined;
    /** The burden: its rubric, and the crossing its surfaces are looked up in (resolved before the store is read). */
    readonly burden?: {
        readonly rubric: BurdenRubric;
        readonly crossing: () => Promise<Crossed>;
    } | undefined;
    /** The doctrine file and its read (null: no file). Absent: no doctrine, so every `doctrine:` skip is stale. */
    readonly doctrine?: {
        readonly file: string;
        readonly read: () => DoctrineRead | null;
    } | undefined;
    /** The ladder's read (null: no file, every class R1); with a floor gate, adds the `@door` row. Absent: no `@door` row (`gate ci`). */
    readonly ladder?: {
        readonly read: () => DoorLadder | null;
    } | undefined;
    readonly applyModes?: boolean | undefined;
    /** The work profile being checked: with `applyModes`, its `profile_gates` raise a gate's mode. */
    readonly profile?: string | undefined;
    /** Contributing profiles whose `profile_gates` raises join monotonically with `profile` (used by `gate ci` on escalated/joined profiles). */
    readonly profiles?: ReadonlyArray<string> | undefined;
    /** The build's change-impact reader, read once when a floor gate is checked (base: `head.base`, else `origin/main`). */
    readonly changeImpact?: GateDefaults["changeImpact"] | undefined;
    readonly readOnly?: true | undefined;
    /** Distribution review-report judging (`gatePlugin({ reviews })`); absent fails closed as `blocking`. */
    readonly reviews?: GateReviews | undefined;
    /** Merge-base `review_skills` from `.claude/surfaces.yml` (unlock leg): a report naming any other skill reads `blocking`. */
    readonly reviewSkills?: ReadonlyArray<string> | undefined;
    /** Minimum effort required of `review-report@1` evidence (`--effort`). */
    readonly requiredEffort?: GateReviewEffort | undefined;
    /** Explicit PR head / diff sha256 (and expected `<owner>/<repo>` slug) to check `review-report@1` targets against. */
    readonly head?: {
        readonly repo?: string | undefined;
        readonly headSha?: string | undefined;
        readonly headSource?: ReviewHeadSource | undefined;
        readonly diffSha256?: string | undefined;
        readonly base?: string | undefined;
        /** The branch a verified pull request lands on: a review report may then speak for `headSha` across its merges (`gateBoundToHead`). */
        readonly landing?: Landing | undefined;
        /** The branch `headSha` is the head of, when a trusted event names it (`gate ci`). */
        readonly branch?: string | undefined;
    } | undefined;
    /** The issue's decoded receipts, which `knownActors` reads per gate; `checkGates` populates this from its listing. */
    readonly issueReceipts?: ReadonlyArray<GateReceipt> | undefined;
    /** Map from each decoded receipt in `issueReceipts` to its store `created_at` timestamp (for per-receipt cutover checks). */
    readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
    /** Whether the org has Mandate active (from `GET /v1/gates/receipts` `mandate_active`); under Mandate, prose human refutations and stale-review grants fail closed. */
    readonly mandateActive?: boolean | undefined;
    /** The org's prose cutover instant (from `GET /v1/gates/receipts` `prose_cutover_at`): an unstamped skip, door-signoff, or review grant created at or after it fails closed. */
    readonly proseCutoverAt?: string | undefined;
    readonly now: Date;
    readonly asks?: {
        readonly pr?: number | undefined;
        readonly repo?: string | undefined;
        readonly repoTrusted?: boolean | undefined;
        readonly json?: boolean | undefined;
    } | undefined;
    /** The remediation surface bar (default: `gitSurfaceBar(g, cwd, registry ? { registry } : undefined)`). */
    readonly surfaceBar?: SurfaceBar | undefined;
    /** Repo-relative surfaces registry path for the remediation surface bar (default `.claude/surfaces.yml`). */
    readonly registry?: string | undefined;
}
/** The receipt deciding a gate, with the marker version it was parsed from. */
export interface Latest {
    readonly receipt: GateReceipt;
    readonly version: "v1" | "v2";
    readonly at: string;
    readonly id?: string | undefined;
    /** The receipt's row in the issue's listing: it orders receipts the store gave one time. Set only where `issueReceipts` is that listing in full. */
    readonly row?: number | undefined;
}
export interface Judged {
    readonly status: GateStatus;
    readonly why?: string;
    /** The artifact bytes a `pass` was judged on, live or the stored copy. */
    readonly bytes?: Uint8Array;
}
type DigestCache = Map<string, AssetDigest>;
/** What judging one issue's receipts reads: the store, git, the directory, the issue, and optional review-report config. */
export type JudgeOn = Pick<CheckInput, "ep" | "g" | "cwd" | "issue" | "reviews" | "reviewSkills" | "requiredEffort" | "head" | "issueReceipts" | "receiptAt" | "mandateActive" | "proseCutoverAt"> & {
    readonly warn?: ((line: string) => void) | undefined;
};
/** One check: its input plus what it has read so far. */
export interface Checking {
    readonly input: JudgeOn;
    readonly digests: DigestCache;
    /** Per-check cache handed to `reviews.freshness`. */
    readonly fresh?: Map<string, unknown> | undefined;
    /** Cached distribution `reviews.skills` list shared across calls in one check. */
    readonly skills?: {
        value?: ReadonlyArray<string>;
    } | undefined;
    /** The git checkouts the issue's `git` artifacts live in (for a `repo:no-eris-yaml` skip), resolved once. */
    gitRepos: ReadonlyArray<string>;
    roots?: ReadonlyArray<string>;
}
/** A listing's decoded receipts, failing closed on undecodable structured records or unparseable timestamps. */
export declare const receiptsOfListing: (records: ReadonlyArray<ListedReceipt>, issue?: string) => GateReceipt[];
/** A listing's decoded receipts paired with their store `created_at` timestamps; fails closed on undecodable rows or unparseable timestamps. */
export declare function listingReceiptsWithAt(records: ReadonlyArray<ListedReceipt>, issue?: string): {
    readonly receipts: GateReceipt[];
    readonly receiptAt: ReadonlyMap<GateReceipt, string>;
};
/** Each gate's latest decoded receipt for `issue`, by the server's `created_at` UTC epoch ns (ties go to the later row); fails closed on undecodable rows or unparseable timestamps. */
export declare function latestListingReceipts(records: ReadonlyArray<ListedReceipt>, issue: string): GateReceipt[];
/** The first evidence item whose digest does not hold, and why, or null. A failure to read a digest is not a verdict: it stops the check. */
export declare function badDigest(c: Checking, evidence: ReadonlyArray<GateEvidence>): Promise<string | null>;
/** A copy's bytes when they decode to its recorded length and the artifact's sha256, else null. */
export declare function verifiedCopy(copy: GateArtifactCopy, sha256: string): Buffer | null;
/**
 * The bytes a receipt's artifact was recorded over: its carried copy, the store's copy, or the live
 * artifact while it still hashes to the receipt's sha256. Null when none verifies; a later byte
 * change to the live file is never read as what was recorded.
 */
export declare function recordedBytes(ep: GatesEndpoint, g: Git, cwd: string, issue: string, artifact: GateArtifact, readRetry?: RetryOpts): Promise<Uint8Array | null>;
/** The judged status, held to the gate's evidence shape (`shape.ts`) when it passes: a pass short of it reads `incomplete`. */
export declare function statusOf(c: Checking, latest: Latest | undefined, doctrine: DoctrineRead | null): Promise<Judged>;
/**
 * The blocking and major findings of `report`, on `latest`'s receipt, that count as open: `now`, by the
 * endorsements an ordinary judgement takes, and `then`, by those the issue held when the receipt was
 * recorded. On a report an ordinary judgement refuses for its recorder, independence, skill or repository, every
 * refutation is open `now`.
 */
export declare function openFindings(c: Checking, latest: Latest, report: GateReviewReport): Promise<{
    readonly now: readonly GateReviewFinding[];
    readonly then: readonly GateReviewFinding[];
}>;
/** What judging a receipt's review reports found: why they do not pass, or the staleness a human accepted and the commit each report was matched to (`heads`, in full). */
export type JudgedReports = {
    readonly failed: Judged;
} | {
    readonly accepted: readonly string[];
    readonly heads: readonly string[];
};
/**
 * Judge `reports` (each on `latest`'s receipt) at `c.input.head`: the skill, reviewer binding, findings,
 * classes, effort, head, diff and staleness checks. The receipt's own verdict is not read here, since one
 * report's open finding makes the whole receipt `BLOCKING`.
 */
export declare function judgeReports(c: Checking, latest: Latest, reports: ReadonlyArray<GateReviewReportEvidence>): Promise<JudgedReports>;
export interface HumanGrantOptions {
    /** Issue key the receipt must belong to (verified against `receipt.issue` and `mandate.scope`). */
    readonly issue?: string | undefined;
    /** Expected canonical Mandate scope for a v3 `MandateStamp` (e.g. `doorSignoffScope(door, issue)`). */
    readonly expectedScope?: string | null | undefined;
    /** Require a direct human passkey root (`mandate.id === mandate.root_id`) on the stamp (default: `true`). */
    readonly directRootOnly?: boolean | undefined;
    /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose fails closed. */
    readonly proseCutoverAt?: string | undefined;
    /** Require a matching v3 `MandateStamp` regardless of `proseCutoverAt`. */
    readonly requireMandate?: boolean | undefined;
}
/**
 * Why a human sign-off receipt does not hold, or null: it exists, passes, matches `opts.issue`, and
 * carries either a verified v3 `MandateStamp` matching `opts.expectedScope` (requiring a direct
 * human passkey root `id === root_id` by default) or (before `opts.proseCutoverAt` and without
 * `opts.requireMandate`) a prose human grant. A v3 receipt carrying a mismatched or delegated
 * `mandate` stamp always fails closed (`mandate-scope-mismatch`), never falling back to prose
 * `authorized`.
 */
export declare function humanGrantGap(latest: Latest | undefined, status: GateStatus, opts?: HumanGrantOptions): string | null;
/** The issue's listing, re-read on `delays` until it holds every `expect` id, or `gate-receipt-unseen`. */
export declare function readListing(input: Pick<CheckInput, "ep" | "issue" | "expect" | "expectDelaysMs" | "sleep" | "readRetry">): Promise<ReceiptListingRead>;
/**
 * Whether an open blocking ask applies to the check's target PR context.
 * Without a target PR (issue-level check), every ask bound to the issue holds.
 * With a target PR (`--pr <N>` or `gate ci`), asks scoped to another `binds.pr`
 * (or another `binds.repo` when both repos are known) do not block sibling PRs,
 * while issue-wide asks (no `binds.pr`) still hold.
 */
export declare function askMatchesPrContext(a: AskRow, target: {
    readonly pr?: number | undefined;
    readonly repo?: string | undefined;
}): boolean;
/** The row naming the earlier policy an issue in flight across a raise is judged on. */
export declare function grandfatheredRow(g: Grandfathered): string;
/** Judge every named gate, print one row each and the derived rows, and stop with `gate-check-failed` unless all pass. */
export declare function checkGates(input: CheckInput): Promise<void>;
export {};
