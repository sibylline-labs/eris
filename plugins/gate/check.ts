/**
 * check.ts — `eris gate check`: read the issue's receipts and judge each named gate by its latest
 * receipt, by the server's `created_at` (never the local clock; a tie goes to the later row):
 *
 *   no receipt                                   → missing           (fails)
 *   an evidence digest that does not hold        → bad-digest        (fails)
 *   review-report evidence                       → blocking (public default with no reviews seam), or judged via reviews (blocking / drift / review-stale / pass)
 *   BLOCKING                                     → blocking          (fails)
 *   SKIPPED stamped with a mandate (v3)          → skipped when `mandate.scope` matches `gate:skip` for `(gate, issue)`, else `unauthorized-skip` (fails)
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

import { existsSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import {
  activePosture,
  ASKS_LIST_MAX,
  type AskRow,
  artifactCopy,
  assetDigest,
  type AssetDigest,
  classifyClasses,
  DEFINE_FUTURE_GATE,
  DOCTRINE_GRANT,
  type DecodedListedReceipt,
  decodeListedReceipt,
  deriveReviewPass,
  doctrineActor,
  doctrineGrantPosture,
  doctrineShaped,
  doctrineSkipBlocker,
  type DoctrineRead,
  doorSignoffScope,
  FLOOR_GATES,
  GATE_RECEIPT_SCHEMA_V3,
  type GateArtifact,
  type GateArtifactCopy,
  type GateDoctrinePolicy,
  type GateEvidence,
  type GateModeSource,
  type GateReceipt,
  type GateReviewEffort,
  type GateReviewFinding,
  type GateReviewReport,
  type GateReviewReportEvidence,
  type GatesEndpoint,
  countsOpen,
  GATE_BLOCKING_SEVERITIES,
  hasValidDoorSignoffStamp,
  independenceFailure,
  hasValidMandateStamp,
  hasValidSkipMandateStamp,
  invalidDoctrine,
  isAtOrAfterCutover,
  isGateMediaEvidence,
  type KnownActors,
  isGateReviewReportEvidence,
  isHumanGrant,
  isValidTargetRepo,
  joinGateMode,
  type ListedReceipt,
  listAsks,
  listReceipts,
  modeSource,
  NO_ERIS_YAML_GRANT,
  noErisYamlSkipBlocker,
  parseTimestampNs,
  type ReceiptListingRead,
  REQUIREMENTS,
  type ReviewDiffSource,
  type ReviewHeadSource,
  type ReviewMainState,
  repoGrantShaped,
  requirementsFor,
  reviewReceiptBindingFailure,
  reviewReportDigest,
  RUNGS,
  sha256Hex,
  staleness,
  type RetryOpts,
  retryRateLimited,
  vocabularyClasses,
} from "eris/gates-contract";
import { branchesAt, checkedOutBranch, FINAL_GATES, rebuildDiff, recordedCommits, resolveArtifact, resolveTargetHead, targetRoot } from "./artifact";
import { defaultTip } from "./contained";
import { type BurdenRubric, burdenOf, type EvidenceKind, owedBy, owedWarning, unmet } from "./burden";
import { assertValidListing, precondition, stop, unwrap } from "./failure";
import { effectiveClass } from "./floor";
import { frontendTouch } from "./frontend";
import { DEPLOYED, FIRST_CONTACT, PARITY, shapeGap } from "./shape";
import { commitBoundToHead, type Git, isAncestor, ok, originSlug, repoRoot, revParse, run } from "./git";
import type { GateDefaults, GateReviews, Grandfathered, PulledTree } from "./index";
import { activeReplaces, anyDeclaredIngress, judgeImpact, undeclaredReplaces } from "./impact";
import { gateBoundToHead, type Landing } from "./landing";
import { BLEED_REDUCING, type DoorLadder, DOOR_SIGNOFF, doorRungs, RUNG_MEANS } from "./ladder";
import { knownActors, skipGate, validateTarget } from "./record";
import { gitSurfaceBar, remediateRow, stateOf, type SurfaceBar } from "./remediate";
import type { Crossed } from "./surfaces";
import { TIER_ONE_GATES, type TierOneHold, tierOneHold } from "./tier-one";

export type GateStatus =
  | "missing"
  | "bad-digest"
  | "blocking"
  | "unresolved"
  | "drift"
  | "other-branch"
  | "pass"
  | "incomplete"
  | "skipped"
  | "unauthorized-skip"
  | "doctrine-stale"
  | "review-stale"
  | "deferred"
  | "forbidden"
  | "absent";

const FAILING: ReadonlySet<GateStatus> = new Set(["missing", "bad-digest", "blocking", "unresolved", "drift", "other-branch", "incomplete", "unauthorized-skip", "doctrine-stale", "review-stale", "forbidden"]);

const PLAN_REVIEW = "plan-review";

/** The gates that end a run: checking one also refuses an open blocking ask and a held one. */
export const TERMINAL_GATES: ReadonlyArray<string> = [FINAL_GATES];

/** About 31 s across 8 reads: the store's observed read lag is seconds to about a minute. */
export const EXPECT_RETRY_DELAYS_MS: ReadonlyArray<number> = [250, 500, 1000, 2000, 4000, 8000, 15000];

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
  readonly burden?: { readonly rubric: BurdenRubric; readonly crossing: () => Promise<Crossed> } | undefined;
  /** The doctrine file and its read (null: no file). Absent: no doctrine, so every `doctrine:` skip is stale. */
  readonly doctrine?: { readonly file: string; readonly read: () => DoctrineRead | null } | undefined;
  /** The ladder's read (null: no file, every class R1); with a floor gate, adds the `@door` row. Absent: no `@door` row (`gate ci`). */
  readonly ladder?: { readonly read: () => DoorLadder | null } | undefined;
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
  readonly head?:
    | {
        readonly repo?: string | undefined;
        readonly headSha?: string | undefined;
        readonly headSource?: ReviewHeadSource | undefined;
        readonly diffSha256?: string | undefined;
        readonly base?: string | undefined;
        /** The branch a verified pull request lands on: a review report may then speak for `headSha` across its merges (`gateBoundToHead`). */
        readonly landing?: Landing | undefined;
        /** The branch `headSha` is the head of, when a trusted event names it (`gate ci`). */
        readonly branch?: string | undefined;
      }
    | undefined;
  /** The issue's decoded receipts, which `knownActors` reads per gate; `checkGates` populates this from its listing. */
  readonly issueReceipts?: ReadonlyArray<GateReceipt> | undefined;
  /** Map from each decoded receipt in `issueReceipts` to its store `created_at` timestamp (for per-receipt cutover checks). */
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  /** Whether the org has Mandate active (from `GET /v1/gates/receipts` `mandate_active`); under Mandate, prose human refutations and stale-review grants fail closed. */
  readonly mandateActive?: boolean | undefined;
  /** The org's prose cutover instant (from `GET /v1/gates/receipts` `prose_cutover_at`): an unstamped skip, door-signoff, or review grant created at or after it fails closed. */
  readonly proseCutoverAt?: string | undefined;
  readonly now: Date;
  readonly asks?: { readonly pr?: number | undefined; readonly repo?: string | undefined; readonly repoTrusted?: boolean | undefined; readonly json?: boolean | undefined } | undefined;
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
  readonly skills?: { value?: ReadonlyArray<string> } | undefined;
  /** The git checkouts the issue's `git` artifacts live in (for a `repo:no-eris-yaml` skip), resolved once. */
  gitRepos: ReadonlyArray<string>;
  roots?: ReadonlyArray<string>;
}

/** A listing's decoded receipts, failing closed on undecodable structured records or unparseable timestamps. */
export const receiptsOfListing = (records: ReadonlyArray<ListedReceipt>, issue = "(listing)"): GateReceipt[] =>
  records.map((c) => unwrap(decodeListedReceipt(c, issue)).receipt);

/** A listing's decoded receipts paired with their store `created_at` timestamps; fails closed on undecodable rows or unparseable timestamps. */
export function listingReceiptsWithAt(
  records: ReadonlyArray<ListedReceipt>,
  issue = "(listing)",
): { readonly receipts: GateReceipt[]; readonly receiptAt: ReadonlyMap<GateReceipt, string> } {
  const receipts: GateReceipt[] = [];
  const receiptAt = new Map<GateReceipt, string>();
  for (const row of records) {
    const d = unwrap(decodeListedReceipt(row, issue));
    receipts.push(d.receipt);
    receiptAt.set(d.receipt, d.at);
  }
  return { receipts, receiptAt };
}

/** Each gate's latest decoded receipt for `issue`, by the server's `created_at` UTC epoch ns (ties go to the later row); fails closed on undecodable rows or unparseable timestamps. */
export function latestListingReceipts(records: ReadonlyArray<ListedReceipt>, issue: string): GateReceipt[] {
  const latest = new Map<string, { readonly receipt: GateReceipt; readonly atNs: bigint }>();
  for (const row of records) {
    const d = unwrap(decodeListedReceipt(row, issue));
    if (d.receipt.issue !== issue) continue;
    const prev = latest.get(d.receipt.gate);
    if (prev === undefined || d.atNs >= prev.atNs) latest.set(d.receipt.gate, { receipt: d.receipt, atNs: d.atNs });
  }
  return [...latest.values()].map((x) => x.receipt);
}

const VOCAB_PATH = /^(?!\/)(?!-)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\\)[^\u0000]+$/;

/** Ancestor directories of a repo-relative POSIX path (`a/b/c` -> `["a", "a/b"]`). */
function vocabAncestors(path: string): string[] {
  const parts = posix.normalize(path).split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/**
 * Read a regular (non-symlink, no symlink ancestor) git blob at `rev:path`.
 * Returns null when the path is invalid, missing, a symlink, or git fails.
 */
async function readRegularBlob(g: Git, root: string, rev: string, path: string): Promise<Buffer | null> {
  if (!VOCAB_PATH.test(path) || rev === "" || /^-/.test(rev)) return null;
  const normalized = posix.normalize(path);
  const exact = [...vocabAncestors(normalized), normalized];
  const ls = await run(g, root, ["ls-tree", "-z", rev, "--", ...exact]);
  if (!ok(ls)) return null;
  let isBlob = false;
  for (const rec of ls.stdout.toString("utf8").split("\0")) {
    if (rec === "") continue;
    if (rec.startsWith("120000 ")) return null;
    const tab = rec.indexOf("\t");
    if (tab !== -1 && rec.slice(tab + 1) === normalized && rec.slice(0, tab).includes(" blob ")) isBlob = true;
  }
  if (!isBlob) return null;
  const shown = await run(g, root, ["show", `${rev}:${normalized}`]);
  return ok(shown) ? shown.stdout : null;
}

/**
 * When a report's vocabulary differs from `main` only because `headRev` adds monotone-tighter
 * class sections on top of `main`'s exact bytes, return `headRev`'s vocabulary sha256 and class
 * list so `deriveReviewPass` verifies `classes_checked` against `headRev` and `staleness` does
 * not report the review as behind `main`. Any mismatch, wider edit, symlink, moved `main`, or
 * unreadable side returns null (fail closed to `main`).
 */
async function tighterHeadVocabulary(
  c: Checking,
  report: GateReviewReport,
  mainVocab: ReviewMainState["vocabulary"],
  headRev: string,
): Promise<{ readonly sha256: string; readonly classes: string[] } | null> {
  if ("why" in mainVocab) return null;
  const reportSha = report.reviewer.vocabulary.sha256.toLowerCase();
  const mainSha = mainVocab.sha256.toLowerCase();
  if (reportSha === mainSha) return null;
  const root = await targetRoot(c.input.g, c.input.cwd, report.target.repo);
  if (root === null) return null;
  const baseRef = c.input.head?.base ?? "origin/main";
  const path = report.reviewer.vocabulary.path;
  const baseBytes = await readRegularBlob(c.input.g, root, baseRef, path);
  if (baseBytes === null || sha256Hex(baseBytes).toLowerCase() !== mainSha) return null;
  const headBytes = await readRegularBlob(c.input.g, root, headRev, path);
  if (headBytes === null) return null;
  const headSha = sha256Hex(headBytes).toLowerCase();
  if (headSha !== reportSha) return null;
  const baseText = baseBytes.toString("utf8");
  const headText = headBytes.toString("utf8");
  if (classifyClasses({ kind: "text", text: baseText }, { kind: "text", text: headText }).verdict !== "tighter") return null;
  const classes = vocabularyClasses(headText);
  return classes.length > 0 ? { sha256: headSha, classes } : null;
}
function gitMetadataArtifact(top: string): string {
  const dotGit = join(top, ".git");
  const head = join(dotGit, "HEAD");
  return existsSync(head) ? head : dotGit;
}

async function issueRoots(c: Checking): Promise<ReadonlyArray<string>> {
  if (c.roots !== undefined) return c.roots;
  const repos = new Set<string>(c.gitRepos);
  if (c.input.head?.repo !== undefined) repos.add(c.input.head.repo);
  const roots: string[] = [];
  if (repos.size > 0) {
    for (const repo of repos) {
      const root = await targetRoot(c.input.g, c.input.cwd, repo);
      if (root === null) return (c.roots = []);
      if (!roots.includes(root)) roots.push(root);
    }
    return (c.roots = roots);
  }
  const top = await repoRoot(c.input.g, c.input.cwd);
  if (top !== null) roots.push(top);
  return (c.roots = roots);
}

/** The first evidence item whose digest does not hold, and why, or null. A failure to read a digest is not a verdict: it stops the check. */
export async function badDigest(c: Checking, evidence: ReadonlyArray<GateEvidence>): Promise<string | null> {
  for (const [i, e] of evidence.entries()) {
    if (isGateReviewReportEvidence(e)) {
      if (reviewReportDigest(e.report, e.body) !== e.sha256) return `evidence[${i}] (review-report) does not match its sha256`;
      continue;
    }
    if (!isGateMediaEvidence(e)) {
      if (sha256Hex(e.content) !== e.sha256) return `evidence[${i}] (${e.kind}) does not match its sha256`;
      continue;
    }
    let stored = c.digests.get(e.asset_url);
    if (stored === undefined) {
      stored = unwrap(await assetDigest(c.input.ep, e.asset_url));
      c.digests.set(e.asset_url, stored);
    }
    if (stored._tag === "Gone") return `evidence[${i}] (${e.kind}): ${stored.why}`;
    if (stored.sha256 !== e.sha256 || stored.bytes !== e.bytes) return `evidence[${i}] (${e.kind}) does not match the stored asset's digest`;
  }
  return null;
}

/** A copy's bytes, or null when its content does not decode. */
function decodeCopy(copy: GateArtifactCopy): Buffer | null {
  try {
    return gunzipSync(Buffer.from(copy.content, "base64"));
  } catch {
    return null;
  }
}

/** A copy's bytes when they decode to its recorded length and the artifact's sha256, else null. */
export function verifiedCopy(copy: GateArtifactCopy, sha256: string): Buffer | null {
  const bytes = decodeCopy(copy);
  return bytes !== null && bytes.byteLength === copy.bytes && sha256Hex(bytes) === sha256 ? bytes : null;
}

/**
 * The bytes a receipt's artifact was recorded over: its carried copy, the store's copy, or the live
 * artifact while it still hashes to the receipt's sha256. Null when none verifies; a later byte
 * change to the live file is never read as what was recorded.
 */
export async function recordedBytes(
  ep: GatesEndpoint,
  g: Git,
  cwd: string,
  issue: string,
  artifact: GateArtifact,
  readRetry?: RetryOpts,
): Promise<Uint8Array | null> {
  if (artifact.copy !== undefined) {
    const carried = verifiedCopy(artifact.copy, artifact.sha256);
    if (carried !== null) return carried;
  }
  const stored = unwrap(readRetry !== undefined ? await retryRateLimited(() => artifactCopy(ep, artifact.sha256), readRetry) : await artifactCopy(ep, artifact.sha256));
  const copied = stored._tag === "NotStored" ? null : verifiedCopy(stored.copy, artifact.sha256);
  if (copied !== null) return copied;
  const found = await resolveArtifact(g, cwd, artifact, issue);
  return found?.kind === "bytes" && sha256Hex(found.bytes) === artifact.sha256 ? found.bytes : null;
}

/** The judged status, held to the gate's evidence shape (`shape.ts`) when it passes: a pass short of it reads `incomplete`. */
export async function statusOf(c: Checking, latest: Latest | undefined, doctrine: DoctrineRead | null): Promise<Judged> {
  const judged = await judge(c, latest, doctrine);
  if (judged.status !== "pass" || latest === undefined) return judged;
  const texts = latest.receipt.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : []));
  const gap = shapeGap(latest.receipt.gate, texts, judged.bytes);
  return gap === null ? judged : { status: "incomplete", why: gap };
}

/** The build's registered review skills, read once per check, or undefined when it names none. */
async function registeredSkillsOf(c: Checking): Promise<ReadonlyArray<string> | undefined> {
  const skills = c.input.reviews?.skills;
  if (skills === undefined) return undefined;
  const slot = c.skills ?? {};
  slot.value ??= typeof skills === "function" ? await skills({ cwd: c.input.cwd, env: c.input.g.env }) : skills;
  return slot.value;
}

interface Endorsement {
  readonly known: KnownActors;
  readonly issue: string;
  readonly mandateActive: boolean;
}

/** The review skills a report may name: the merge-base registry's and the build's, where each is given. */
async function allowedSkillsOf(c: Checking): Promise<ReadonlyArray<string> | undefined> {
  const { reviewSkills } = c.input;
  const registered = await registeredSkillsOf(c);
  return reviewSkills !== undefined && registered !== undefined ? reviewSkills.filter((s) => registered.includes(s)) : (reviewSkills ?? registered);
}

/** Who may endorse a refutation on a report `latest` carries, and under which rules, read from `receipts` (the issue's). */
async function endorsementOf(c: Checking, latest: Latest, receipts: ReadonlyArray<GateReceipt> = c.input.issueReceipts ?? []): Promise<Endorsement> {
  const { issue, proseCutoverAt } = c.input;
  return {
    issue,
    mandateActive: c.input.mandateActive === true || isAtOrAfterCutover(latest.at, proseCutoverAt),
    known: knownActors(issue, latest.receipt.gate, receipts, undefined, {
      reviewSkills: await allowedSkillsOf(c),
      requiredEffort: c.input.requiredEffort,
      expectedRepo: c.input.head?.repo,
      humanGrantAllowed:
        proseCutoverAt === undefined
          ? undefined
          : (rcpt: GateReceipt) => {
              const at = c.input.receiptAt?.get(rcpt);
              return at !== undefined && !isAtOrAfterCutover(at, proseCutoverAt);
            },
    }),
  };
}

/**
 * The blocking and major findings of `report`, on `latest`'s receipt, that count as open: `now`, by the
 * endorsements an ordinary judgement takes, and `then`, by those the issue held when the receipt was
 * recorded. On a report an ordinary judgement refuses for its recorder, independence, skill or repository, every
 * refutation is open `now`.
 */
export async function openFindings(c: Checking, latest: Latest, report: GateReviewReport): Promise<{ readonly now: readonly GateReviewFinding[]; readonly then: readonly GateReviewFinding[] }> {
  const allowed = await allowedSkillsOf(c);
  const repo = c.input.head?.repo;
  const admissible =
    reviewReceiptBindingFailure(report, latest.receipt) === null &&
    independenceFailure(report) === null &&
    (allowed === undefined || allowed.includes(report.reviewer.skill.name)) &&
    (repo === undefined || report.target.repo.toLowerCase() === repo.toLowerCase());
  const openBy = ({ known, ...rules }: Endorsement) => report.findings.filter((f) => countsOpen(f, report, known, rules));
  const recorded = parseTimestampNs(latest.at);
  // By time, then row, as the latest receipt is picked. One that cannot be ordered is kept, so a finding it settles does not explain the block.
  const earlier = (c.input.issueReceipts ?? []).filter((r, row) => {
    const at = parseTimestampNs(c.input.receiptAt?.get(r) ?? "");
    if (at === null || recorded === null) return true;
    return at < recorded || (at === recorded && row <= (latest.row ?? Infinity));
  });
  const unsettled = report.findings.filter((f) => f.status !== "fixed" && (GATE_BLOCKING_SEVERITIES as readonly string[]).includes(f.severity));
  return { now: admissible ? openBy(await endorsementOf(c, latest)) : unsettled, then: openBy(await endorsementOf(c, latest, earlier)) };
}

/** What judging a receipt's review reports found: why they do not pass, or the staleness a human accepted and the commit each report was matched to (`heads`, in full). */
export type JudgedReports = { readonly failed: Judged } | { readonly accepted: readonly string[]; readonly heads: readonly string[] };

/**
 * Judge `reports` (each on `latest`'s receipt) at `c.input.head`: the skill, reviewer binding, findings,
 * classes, effort, head, diff and staleness checks. The receipt's own verdict is not read here, since one
 * report's open finding makes the whole receipt `BLOCKING`.
 */
export async function judgeReports(c: Checking, latest: Latest, reports: ReadonlyArray<GateReviewReportEvidence>): Promise<JudgedReports> {
  const r = latest.receipt;
  const accepted: string[] = [];
  const heads: string[] = [];
  for (const e of reports) {
    const reviews = c.input.reviews;
    if (reviews === undefined) {
      return { failed: { status: "blocking", why: "review-report evidence is judged only by an eris build that registers review skills; this build reads it as blocking" } };
    }
    const skill = e.report.reviewer.skill.name;
    if (c.input.reviewSkills !== undefined && !c.input.reviewSkills.includes(skill)) {
      const listed = c.input.reviewSkills.length > 0 ? c.input.reviewSkills.join(", ") : "none";
      return { failed: { status: "blocking", why: `review skill ${skill} is not a registered review skill (review_skills at the merge-base: ${listed}); a human registers it` } };
    }
    const registeredSkills = await registeredSkillsOf(c);
    if (registeredSkills !== undefined && !registeredSkills.includes(skill)) {
      const listed = registeredSkills.length > 0 ? registeredSkills.join(", ") : "none";
      return { failed: { status: "blocking", why: `review skill ${skill} is not a registered review skill (registered: ${listed}); a human registers it` } };
    }
    const unbound = reviewReceiptBindingFailure(e.report, r);
    if (unbound !== null) return { failed: { status: "blocking", why: unbound } };
    if (!isValidTargetRepo(e.report.target.repo)) {
      const label = e.report.target.repo.replace(/\s+/g, " ").trim();
      return { failed: { status: "blocking", why: `review-report target.repo ${label || "(blank)"} is not a valid <owner>/<repo> slug` } };
    }
    if (c.input.head?.repo !== undefined) {
      if (!isValidTargetRepo(c.input.head.repo)) {
        const label = c.input.head.repo.replace(/\s+/g, " ").trim();
        return { failed: { status: "blocking", why: `expected repo ${label || "(blank)"} is not a valid <owner>/<repo> slug` } };
      }
      if (e.report.target.repo.toLowerCase() !== c.input.head.repo.toLowerCase()) {
        return { failed: { status: "blocking", why: `review-report target.repo ${e.report.target.repo} does not match expected repo ${c.input.head.repo}` } };
      }
    }
    const resolved = await resolveTargetHead(c.input.g, c.input.cwd, e.report.target.repo, c.input.head?.base, c.input.head?.headSha, e.report.target.head_sha, e.report.target.pr, (top, recorded, head) =>
      gateBoundToHead(c.input.g, top, r.gate, recorded, head, c.input.head?.landing, [{ vocabulary: e.report.reviewer.vocabulary.path, skill }]),
    );
    const headSha = resolved?.headSha ?? c.input.head?.headSha;
    const diffSha256 = c.input.head?.diffSha256 ?? resolved?.diffSha256;
    const fresh = await reviews.freshness({
      report: e.report,
      cwd: c.input.cwd,
      env: c.input.g.env,
      targetRoot: () => targetRoot(c.input.g, c.input.cwd, e.report.target.repo),
      cache: c.fresh ?? new Map(),
    });
    for (const note of fresh.notes ?? []) c.input.warn?.(note);
    const headRev = headSha ?? "HEAD";
    const tighterVocab = await tighterHeadVocabulary(c, e.report, fresh.main.vocabulary, headRev);
    const headSource: ReviewHeadSource = c.input.head?.headSource ?? (c.input.head?.headSha !== undefined ? "--head-sha" : "checkout HEAD");
    const diffSource: ReviewDiffSource = c.input.head?.diffSha256 !== undefined ? "--diff-sha256" : headSource;
    const endorsement = await endorsementOf(c, latest);
    const derived = deriveReviewPass(e.report, {
      requiredEffort: c.input.requiredEffort,
      expectedRepo: c.input.head?.repo,
      headSha,
      headSource,
      diffSha256,
      diffSource,
      vocabularyClasses: tighterVocab?.classes ?? fresh.classes,
      ...endorsement,
    });
    if (!derived.pass) return { failed: { status: derived.status, why: derived.why } };
    if (headSha === undefined || diffSha256 === undefined) {
      const missing = [headSha === undefined ? "head_sha" : null, diffSha256 === undefined ? "diff_sha256" : null].filter((x): x is string => x !== null).join(" and ");
      const repoLabel = e.report.target.repo.replace(/\s+/g, " ").trim();
      const detail =
        resolved === null
          ? `no checkout of ${repoLabel} here or in the clone-root map`
          : `could not compute ${missing} in ${repoLabel}`;
      return {
        failed: {
          status: "unresolved",
          why: `cannot verify review-report target ${missing} (${detail}); run from a checkout of ${repoLabel} or pass --head-sha and --diff-sha256`,
        },
      };
    }
    heads.push(headSha);
    // A stale or unverifiable skill/vocabulary falls back to human approval, never to a pass.
    const effectiveMain: ReviewMainState = tighterVocab === null ? fresh.main : { ...fresh.main, vocabulary: { sha256: tighterVocab.sha256 } };
    const stale = staleness(e.report, effectiveMain);
    if (stale.length === 0) continue;
    if (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
      if (hasValidDoorSignoffStamp(r, `review-stale:${r.gate}`, c.input.issue, { directRootOnly: true })) {
        accepted.push(...stale);
        continue;
      }
      return {
        failed: {
          status: "review-stale",
          why: `${stale.join("; ")}; v3 mandate stamp does not cover direct-root door:signoff for review-stale:${r.gate} on ${c.input.issue}`,
        },
      };
    }
    if (endorsement.mandateActive) {
      return {
        failed: {
          status: "review-stale",
          why: `${stale.join("; ")}; prose approval is retired under Mandate (re-run the review on main or record with a direct-root door:signoff mandate stamp)`,
        },
      };
    }
    if (!isHumanGrant(r.authorized)) return { failed: { status: "review-stale", why: `${stale.join("; ")}; needs human approval` } };
    accepted.push(...stale);
  }
  return { accepted, heads };
}

async function judge(c: Checking, latest: Latest | undefined, doctrine: DoctrineRead | null): Promise<Judged> {
  if (latest === undefined) return { status: "missing" };
  const r = latest.receipt;
  const bad = await badDigest(c, r.evidence);
  if (bad !== null) return { status: "bad-digest", why: bad };
  const judgedReports = await judgeReports(c, latest, r.evidence.filter(isGateReviewReportEvidence));
  if ("failed" in judgedReports) return judgedReports.failed;
  const { accepted } = judgedReports;
  if (r.verdict === "BLOCKING") return { status: "blocking" };
  // A gateway-stamped mandate use is the skip's grant; a prose grant beside it is context and never a fallback for a mismatched stamp.
  if (r.verdict === "SKIPPED" && r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
    if (hasValidSkipMandateStamp(r, c.input.issue)) return { status: "skipped" };
    return {
      status: "unauthorized-skip",
      why: `v3 mandate stamp scope does not match gate:skip for ${r.gate} on ${c.input.issue}; re-record the skip with 'eris gate skip --mandate'`,
    };
  }
  const retired = proseRetiredAt(r, latest.at, c.input.proseCutoverAt, c.input.issue);
  if (retired !== null) return { status: "unauthorized-skip", why: `prose skip authority retired at ${retired} on this org; skip with --mandate` };
  if (r.verdict === "SKIPPED" && r.authorized !== undefined && doctrineShaped(r.authorized)) {
    const posture = doctrineGrantPosture(r.authorized);
    if (posture === null) return { status: "unauthorized-skip", why: `--authorized ${r.authorized} is not doctrine:<posture>; re-record the skip with 'eris gate skip'` };
    const blocker = doctrineSkipBlocker(doctrine, posture, r.gate);
    if (blocker === null) return { status: "skipped" };
    return { status: "doctrine-stale", why: `${r.authorized} no longer pre-authorizes skipping ${r.gate}: ${blocker}` };
  }
  if (r.verdict === "SKIPPED" && r.authorized !== undefined && repoGrantShaped(r.authorized)) {
    if (r.authorized !== NO_ERIS_YAML_GRANT) return { status: "unauthorized-skip", why: `--authorized ${r.authorized} is not ${NO_ERIS_YAML_GRANT}; re-record the skip with 'eris gate skip'` };
    if (r.gate !== DEFINE_FUTURE_GATE) return { status: "unauthorized-skip", why: `--authorized ${NO_ERIS_YAML_GRANT} only pre-authorizes skipping ${DEFINE_FUTURE_GATE}, not ${r.gate}` };
    const blocker = noErisYamlSkipBlocker(await issueRoots(c), r.gate);
    if (blocker === null) return { status: "skipped" };
    return { status: "doctrine-stale", why: `${r.authorized} no longer pre-authorizes skipping ${r.gate}: ${blocker}` };
  }
  if (r.verdict === "SKIPPED") {
    // A v1 doctrine skip predates the grant field; it carried the grant as evidence prose.
    if (isHumanGrant(r.authorized) || (latest.version === "v1" && r.doctrine !== undefined)) return { status: "skipped" };
    return { status: "unauthorized-skip", why: "a SKIPPED receipt with no --authorized grant; record it with 'eris gate skip'" };
  }
  const acceptedBy =
    r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined
      ? `mandate ${r.mandate.id}`
      : `human grant "${r.authorized}"`;
  const acceptance = accepted.length > 0 ? `${accepted.join("; ")}; accepted by ${acceptedBy}` : undefined;
  const found = await resolveArtifact(c.input.g, c.input.cwd, r.artifact, c.input.issue);
  if (found?.kind === "bytes") {
    if (sha256Hex(found.bytes) !== r.artifact.sha256) return { status: "drift" };
    return acceptance !== undefined ? { status: "pass", why: acceptance, bytes: found.bytes } : { status: "pass", bytes: found.bytes };
  }
  // The live artifact always wins; a stored copy answers only when it cannot be read.
  const live: Judged = found === null ? { status: "drift", why: "the artifact is gone" } : { status: "unresolved", why: found.why };
  let copy = r.artifact.copy;
  if (copy === undefined) {
    const stored = unwrap(await artifactCopy(c.input.ep, r.artifact.sha256));
    if (stored._tag === "NotStored") {
      const rebuilt =
        r.artifact._tag === "file"
          ? await rebuildDiff(
              c.input.g,
              c.input.cwd,
              r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : [])),
              r.artifact.sha256,
            )
          : null;
      if (rebuilt !== null) {
        return { status: "pass", why: `re-derived from git (${live.why})${acceptance !== undefined ? `; ${acceptance}` : ""}`, bytes: rebuilt };
      }
      return found === null ? { status: "drift" } : live;
    }
    copy = stored.copy;
  }
  const bytes = verifiedCopy(copy, r.artifact.sha256);
  if (bytes !== null) {
    return { status: "pass", why: `read from the stored copy (${live.why})${acceptance !== undefined ? `; ${acceptance}` : ""}`, bytes };
  }
  return { status: live.status, why: `${live.why}; the stored copy did not verify` };
}

/**
 * The cutover instant a SKIPPED falls under, or null: created (by the store's time) at or after the
 * org's prose cutover with neither a matching v3 `gate:skip` mandate stamp nor `repo:no-eris-yaml`
 * on `define-future` (the only gate that grant pre-authorizes). A time that does not parse, on
 * either side, falls under the cutover: an unverifiable instant never keeps a prose skip passing.
 */
function proseRetiredAt(r: GateReceipt, at: string, cutover: string | undefined, expectedIssue: string): string | null {
  if (cutover === undefined || r.verdict !== "SKIPPED") return null;
  if (hasValidSkipMandateStamp(r, expectedIssue)) return null;
  if (r.gate === DEFINE_FUTURE_GATE && r.authorized === NO_ERIS_YAML_GRANT) return null;
  return isAtOrAfterCutover(at, cutover) ? cutover : null;
}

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
export function humanGrantGap(latest: Latest | undefined, status: GateStatus, opts?: HumanGrantOptions): string | null {
  if (latest === undefined) return "missing";
  if (status !== "pass") return status;
  const r = latest.receipt;
  if (opts?.issue !== undefined && r.issue !== opts.issue) return "issue-mismatch";
  if (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
    if (opts?.expectedScope === undefined) return "mandate-scope-mismatch";
    return hasValidMandateStamp(r, {
      scope: opts.expectedScope,
      issue: opts.issue,
      directRootOnly: opts.directRootOnly ?? true,
    })
      ? null
      : "mandate-scope-mismatch";
  }
  if (opts?.requireMandate === true || isAtOrAfterCutover(latest.at, opts?.proseCutoverAt)) {
    return "prose-grant-retired";
  }
  return isHumanGrant(r.authorized) ? null : "no human grant";
}

/**
 * Door-binding check for an R0 (`human-before`) `door-signoff` receipt in `checkGates`:
 * - a server-stamped v3 `door:signoff` mandate stamp is already cryptographically bound to `door`
 *   via `mandate.scope === doorSignoffScope(door, issue)` (verified by `humanGrantGap`);
 * - a pre-cutover un-stamped prose `door-signoff` must carry an exact `door: <door>` text evidence
 *   line (matching `checkUnlock`), so a sign-off for another action or class cannot satisfy this R0 door.
 */
function r0SignoffDoorGap(receipt: GateReceipt, door: string): string | null {
  if (receipt.schema === GATE_RECEIPT_SCHEMA_V3 && receipt.mandate !== undefined) return null;
  const expected = `door: ${door}`;
  const hasDoor = receipt.evidence.some(
    (e) => e.kind === "text" && "content" in e && e.content.split(/\r\n|\r|\n/).includes(expected),
  );
  return hasDoor ? null : `does not sign ${door} (no '${expected}' evidence line)`;
}

/** Verified exact `door: <door>` target values carried in inline text evidence of `receipt`, plus whether any text evidence digest failed verification. */
function signoffDoorsOf(receipt: GateReceipt): { readonly doors: string[]; readonly tampered: boolean } {
  const doors: string[] = [];
  let tampered = false;
  for (const e of receipt.evidence) {
    if (e.kind !== "text" || !("content" in e)) continue;
    if (sha256Hex(e.content) !== e.sha256) {
      tampered = true;
      continue;
    }
    for (const line of e.content.split(/\r\n|\r|\n/)) {
      if (line.startsWith("door: ")) doors.push(line.slice("door: ".length));
    }
  }
  return { doors, tampered };
}

/**
 * Chronologically resolve the latest `door-signoff` receipt governing `door` on `issue`:
 * - a passing v3 receipt carrying a `mandate` stamp governs `door` only when its `mandate.scope`
 *   matches `doorSignoffScope(door, issue)` (never via prose `door:` lines);
 * - a passing un-stamped receipt governs `door` only when it carries an exact `door: <door>` line;
 * - a `BLOCKING` or `SKIPPED` receipt with no verified `door:` line (or with any tampered inline
 *   text digest) supersedes all doors (blanket revocation), and one naming `door: <door>` supersedes
 *   that door.
 * Falls back to `fallback` (the issue's overall latest `door-signoff`, if any) so single-door and
 * mismatched-receipt diagnostics preserve exact failure reasons.
 */
function signoffForDoor(
  signoffs: ReadonlyArray<Latest>,
  fallback: Latest | undefined,
  door: string,
  issue: string,
): Latest | undefined {
  const expectedScope = doorSignoffScope(door, issue);
  let matched: Latest | undefined;
  for (const s of signoffs) {
    const r = s.receipt;
    if (r.verdict === "PASS" || r.verdict === "AMENDED") {
      if (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
        if (expectedScope !== null && r.mandate.scope === expectedScope) matched = s;
      } else if (r0SignoffDoorGap(r, door) === null) {
        matched = s;
      }
    } else {
      const { doors: named, tampered } = signoffDoorsOf(r);
      if (tampered || named.length === 0 || named.includes(door)) matched = s;
    }
  }
  return matched ?? fallback;
}

/**
 * Head-binding check for an R0 (`human-before`) `door-signoff` receipt in `checkGates`:
 * - when explicit `--head-sha` is supplied, requires a committed `git` artifact bound to `--head-sha`
 *   (matching `checkUnlock`: `file` artifacts, missing commits, repo mismatches, or code commits after
 *   sign-off fail closed as `stale-head`);
 * - without `--head-sha`, when the receipt is a `git` artifact checked from inside a checkout of that
 *   same repo, binds its commit to checkout `HEAD` (failing closed as `stale-head` if missing a commit
 *   or if non-`thoughts/` paths changed, or a merge came, after sign-off); `file` artifacts (e.g. Workbench or out-of-tree
 *   gate notes) and cross-repo checks without `--head-sha` verify artifact hash integrity only.
 */
async function r0SignoffHeadGap(c: Checking, signoff: Latest): Promise<string | null> {
  const a = signoff.receipt.artifact;
  const explicitHead = c.input.head?.headSha;
  if (a._tag === "git" && c.input.head?.repo !== undefined && a.repo.toLowerCase() !== c.input.head.repo.toLowerCase()) {
    return `stale-head (door-signoff artifact repo ${a.repo} does not match expected repo ${c.input.head.repo})`;
  }
  if (explicitHead !== undefined) {
    if (!/^[0-9a-f]{40}$/i.test(explicitHead)) {
      return `stale-head (--head-sha '${explicitHead.slice(0, 40)}' is not a full 40-hex commit sha)`;
    }
    if (a._tag !== "git" || a.commit === undefined) {
      return "stale-head (the receipt names no commit: a file artifact cannot bind to --head-sha)";
    }
    const top = await targetRoot(c.input.g, c.input.cwd, a.repo);
    if (top === null) {
      return `stale-head (no local checkout of ${a.repo} to verify head binding against ${explicitHead.slice(0, 12)})`;
    }
    const b = await commitBoundToHead(c.input.g, top, a.commit, explicitHead);
    return b.bound ? null : `stale-head (${b.why})`;
  }
  if (a._tag !== "git") return null;
  const top = await repoRoot(c.input.g, c.input.cwd);
  if (top === null) return null;
  const slug = await originSlug(c.input.g, top);
  if (slug === null || slug.toLowerCase() !== a.repo.toLowerCase()) return null;
  if (a.commit === undefined) {
    return "stale-head (the git door-signoff receipt names no commit to bind against checkout HEAD)";
  }
  const head = await revParse(c.input.g, "HEAD", top);
  if (head === null) return "stale-head (checkout HEAD does not resolve)";
  const b = await commitBoundToHead(c.input.g, top, a.commit, head);
  return b.bound ? null : `stale-head (${b.why})`;
}

/**
 * Whether a `final-gates` receipt was recorded on the branch being checked. An issue that ships as several
 * pull requests has one latest receipt, so the next slice would otherwise read green on the last slice's.
 *
 * The receipt's branch must be the checked one, and each commit it names must be that branch's own: in the
 * head's history and not on the base (`--base`, or origin's default branch). The name alone would pass a
 * branch name used again; the commit alone would pass a branch stacked on the one that recorded it. A head
 * already on the default branch is no slice, so it is `same`. `unchecked` keeps the pass and says why.
 */
async function sliceGap(input: Pick<CheckInput, "g" | "cwd" | "head">, r: GateReceipt): Promise<{ readonly kind: "same" } | { readonly kind: "other" | "unchecked"; readonly why: string }> {
  const { g } = input;
  const explicit = input.head?.headSha;
  const named = recordedCommits(r);
  if (named.length === 0) return { kind: "unchecked", why: "the receipt names no commit; record it again to bind it" };
  const top = input.head?.repo === undefined ? await repoRoot(g, input.cwd) : await targetRoot(g, input.cwd, input.head.repo);
  if (top === null) return { kind: "unchecked", why: input.head?.repo === undefined ? "this directory is not a git checkout" : `no checkout of ${input.head.repo} here or in ~/.eris/clones.json` };
  const slug = input.head?.repo ?? (await originSlug(g, top));
  if (slug === null) return { kind: "unchecked", why: "this checkout has no hosted origin" };
  const head = await revParse(g, explicit ?? "HEAD", top);
  if (head === null) return { kind: "other", why: `${explicit ?? "HEAD"} names no commit in this checkout of ${slug}` };
  const main = await defaultTip(g, top);
  if (main !== null && (await isAncestor(g, top, head, main))) return { kind: "same" };
  const base = input.head?.base === undefined ? null : await revParse(g, input.head.base, top);
  const bases = [main, base].filter((b): b is string => b !== null);
  const shallow = await run(g, top, ["rev-parse", "--is-shallow-repository"]);
  // Only a complete clone can say a commit is not in the head's history.
  const complete = ok(shallow) && shallow.stdout.toString("utf8").trim() === "false";
  let unchecked: string | undefined;
  for (const { repo, commit, branches } of named) {
    const at = `recorded at ${commit.slice(0, 12)}${branches.length > 0 ? ` on ${branches.join(", pushed as ")}` : ""}`;
    if (repo.toLowerCase() !== slug.toLowerCase()) {
      if (explicit !== undefined) return { kind: "other", why: `${at} in ${repo}, not ${slug}` };
      unchecked = `it was recorded in ${repo}, and this is a checkout of ${slug}`;
      continue;
    }
    if (commit.toLowerCase() === head) continue;
    const onBranch = branches.length === 0 ? "unknown" : await isCheckedBranch(input, top, head, branches);
    if (onBranch === "no") return { kind: "other", why: `${at}, which is not the branch checked here` };
    if (!(await isAncestor(g, top, commit, head))) {
      if (complete) return { kind: "other", why: `${at}, which is not in the history of ${head.slice(0, 12)}` };
      unchecked = `${at}, and this shallow clone does not hold enough history to place it; fetch the full history`;
      continue;
    }
    for (const b of bases) if (await isAncestor(g, top, commit, b)) return { kind: "other", why: `${at}, which is already on the base` };
    if (!complete) unchecked = `${at}, and this shallow clone may not show whether that is already on the base; fetch the full history`;
    if (onBranch === "unknown") unchecked = branches.length === 0 ? `${at}, on a branch it does not name` : `${at}, and no branch here is known to be the one checked`;
    else if (bases.length === 0) unchecked = `${at}, and origin's default branch is not known here; pass --base`;
  }
  return unchecked !== undefined ? { kind: "unchecked", why: unchecked } : { kind: "same" };
}

/**
 * Whether the branch being checked goes by one of `branches`: it is the event's (`head.branch`), else the
 * checked-out one, else, for a detached or explicit head, any branch whose tip it is. `unknown` when nothing
 * says: no branch is at the head, or one of `branches` is what the checked-out one tracks and `origin` has
 * none of its own name, since a renamed checkout of that branch and a new branch cut from it look the same.
 */
async function isCheckedBranch(input: Pick<CheckInput, "g" | "head">, top: string, head: string, branches: ReadonlyArray<string>): Promise<"yes" | "no" | "unknown"> {
  const { g } = input;
  if (input.head?.branch !== undefined) return branches.includes(input.head.branch) ? "yes" : "no";
  const { local, upstream } = await checkedOutBranch(g, top);
  if (local !== undefined && (await revParse(g, "HEAD", top)) === head) {
    // A local name used again and pushed under a new one is the new one's.
    const pushedAs = upstream !== undefined && upstream !== local && (await revParse(g, `refs/remotes/origin/${upstream}`, top)) === head ? upstream : local;
    if (branches.includes(pushedAs)) return "yes";
    return upstream !== undefined && branches.includes(upstream) && (await revParse(g, `refs/remotes/origin/${local}`, top)) === null ? "unknown" : "no";
  }
  const names = await branchesAt(g, top, head);
  return names.length === 0 ? "unknown" : names.some((n) => branches.includes(n)) ? "yes" : "no";
}

/** The issue's listing, re-read on `delays` until it holds every `expect` id, or `gate-receipt-unseen`. */
export async function readListing(input: Pick<CheckInput, "ep" | "issue" | "expect" | "expectDelaysMs" | "sleep" | "readRetry">): Promise<ReceiptListingRead> {
  const delays = input.expectDelaysMs ?? EXPECT_RETRY_DELAYS_MS;
  const expect = input.expect ?? [];
  const read = async () => unwrap(await retryRateLimited(() => listReceipts(input.ep, input.issue), input.readRetry));
  let listing = await read();
  let unseen = expect.filter((id) => !listing.receipts.some((c) => c.id === id));
  for (let i = 0; unseen.length > 0 && i < delays.length; i++) {
    if (delays[i]! > 0) await input.sleep(delays[i]!);
    listing = await read();
    unseen = expect.filter((id) => !listing.receipts.some((c) => c.id === id));
  }
  if (unseen.length > 0) {
    precondition(
      "gate-receipt-unseen",
      `${unseen.length} expected receipt(s) not in ${input.issue}'s comments after ${delays.length + 1} reads: ${unseen.join(", ")}`,
      "The store's reads lag its writes; re-run the same 'eris gate check ... --expect <ids>' in a minute.\n" +
        "Still unseen: check each id is a comment on this issue ('eris gate record' printed it).",
    );
  }
  return listing;
}

/**
 * Whether an open blocking ask applies to the check's target PR context.
 * Without a target PR (issue-level check), every ask bound to the issue holds.
 * With a target PR (`--pr <N>` or `gate ci`), asks scoped to another `binds.pr`
 * (or another `binds.repo` when both repos are known) do not block sibling PRs,
 * while issue-wide asks (no `binds.pr`) still hold.
 */
export function askMatchesPrContext(
  a: AskRow,
  target: { readonly pr?: number | undefined; readonly repo?: string | undefined },
): boolean {
  if (target.pr === undefined) return true;
  if (a.binds.pr === undefined) return true;
  const sameRepo =
    a.binds.repo === undefined ||
    target.repo === undefined ||
    a.binds.repo.toLowerCase() === target.repo.toLowerCase();
  return a.binds.pr === target.pr && sameRepo;
}

/**
 * The asks holding the gate (open and blocking, or held) bound to the issue, or to `targetPr`, by id
 * in first-seen order. Every row is kept only when its `binds` match the read and it holds, so a server that ignored
 * a filter cannot pass an ask through. A full page fails closed: asks past it may be open.
 */
async function fetchOpenBlockingAsks(ep: GatesEndpoint, issue: string, targetPr?: number): Promise<AskRow[]> {
  const read = async (q: { issue?: string; state: "open" | "held"; blocking?: true }): Promise<ReadonlyArray<AskRow>> => {
    const rows = unwrap(await listAsks(ep, { ...q, limit: ASKS_LIST_MAX }));
    if (rows.length >= ASKS_LIST_MAX) {
      precondition(
        "asks-listing-truncated",
        `the asks listing returned a full page of ${rows.length}; asks past that page may be open, so the check fails closed`,
        "Answer or withdraw stale asks to bring the open blocking set under the page, or page the asks route and update eris.",
      );
    }
    return rows;
  };
  const live = (a: AskRow) => a.state === "held" || (a.state === "open" && a.blocking);
  const holding = async (q: { issue?: string }) => [...(await read({ ...q, state: "open", blocking: true })), ...(await read({ ...q, state: "held" }))].filter(live);
  const rows = (await holding({ issue })).filter((a) => a.binds.issue === issue);
  if (targetPr !== undefined) rows.push(...(await holding({})).filter((a) => a.binds.pr === targetPr));
  const open = new Map<string, AskRow>();
  for (const a of rows) if (!open.has(a.id)) open.set(a.id, a);
  return [...open.values()];
}

const filterBlockingAsks = (rows: ReadonlyArray<AskRow>, target: { readonly pr?: number | undefined; readonly repo?: string | undefined }): AskRow[] =>
  rows.filter((a) => askMatchesPrContext(a, target));

const CHECK_FIX =
  "missing: run the gate, then 'eris gate record <gate> --issue <KEY> --verdict <v> --artifact <path>'.\n" +
  "blocking: resolve the findings, re-run the gate and record its new verdict.\n" +
  "drift: the artifact changed after it passed; re-run the gate on it and record again.\n" +
  "other-branch: the receipt was recorded for another branch of this issue, or before this one was rebased or renamed. Run the\n" +
  "  final gates on this branch and record final-gates again, or run check from a checkout of the branch it was recorded on.\n" +
  "unresolved: run check from a checkout of the artifact's or review target's repo (or list that clone in ~/.eris/clones.json),\n" +
  "  pass --head-sha and --diff-sha256 for review-report targets, or commit the artifact on the issue's branch;\n" +
  "  a receipt with no verifying stored copy can only be recorded again.\n" +
  "bad-digest: the receipt's evidence no longer matches its digest; re-run the gate and record again.\n" +
  "burden: record the gate again with the missing evidence (--test-run, --e2e, --log, --screenshot, ... <file>).\n" +
  "  A define-future over a non-empty delta owes its picture: eris graph diff <baseline.json> <target.delta.json> --image diff.png,\n" +
  "  then record define-future again with --screenshot diff.png.\n" +
  "doctrine-stale: the active posture no longer turns the gate off, or the change is tier-1 and no posture can; run the gate and record it.\n" +
  "review-stale: the review skill or surface vocabulary moved on main after the report was written (or could not be verified);\n" +
  "  re-run the review on main's skill and vocabulary and record it, or (before Mandate) record with a human --authorized grant\n" +
  "  (under Mandate, requires a direct-root v3 door:signoff mandate stamp for review-stale:<gate>).\n" +
  "unauthorized-skip: re-record the skip with 'eris gate skip <gate> --reason <why> --mandate <handle>' matching (gate, issue);\n" +
  "  before the org's prose cutover a human '--authorized <grant>' also records it.\n" +
  "forbidden: this profile must not run that gate; re-recording never clears it. Check the issue with the profile\n" +
  "  that runs it (close: next, not terminus), or a human deletes the receipt comment if the run was wrong.\n" +
  "floor unmet: run the work skill's floor-evidence stage: record a PASS for each named requirement gate on its artifact\n" +
  "  ('eris gate record revert-path --issue <KEY> --verdict PASS --artifact <note>'; SKIPPED never meets the floor),\n" +
  "  or lower the class with a v3 gate:lower_impact mandate stamp (before prose cutover, a human --authorized grant).\n" +
  "@impact below: record the class again at the computed floor or above (--impact), or with a v3 gate:lower_impact mandate stamp (before prose cutover, a human --authorized grant).\n" +
  "  undeclared: record final-gates again, which declares each added door so 'deployed' owes its first-contact.\n" +
  "  refused: the change weakens or leaves ungoverned an external door; fix the door named.\n" +
  "@parity undeclared: declare each replaced target with 'replaces: <ref>' (or record final-gates again), or clear false positives with 'replaces: none <reason>'.\n" +
  "parity: run 'eris gate parity' and record a passing parity receipt carrying 'mode:', 'corpus:', 'diff:', 'waived:', 'tests-transferred:', and 'e2e:'; SKIPPED never meets it.\n" +
  "first-contact: record one real delivery from the real sender, after the deploy (--evidence 'delivery: <id>', 'status: <code>',\n" +
  "  'log: <line>', 'effect: <downstream effect>'); SKIPPED never meets it.\n" +
  "unclassified: apply user-impact@1 and record a gate (understand-scope) with --impact U0|U1|U2|U3.\n" +
  "@remediate violated: a re-review broke actor separation, reused the launch head, or the remediation diff widened a\n" +
  "  surface; a different reviewer re-reviews the new head, or a human signs the widening. hand-off: max_rounds reached;\n" +
  "  a human signs off ('eris gate record remediate --verdict PASS --authorized \"<name> asked: <request>\"'; past the org's\n" +
  "  prose cutover, requires a direct-root v3 door:signoff mandate stamp for door=remediate).\n" +
  "asks: an open blocking ask holds the terminal gate: answer it or withdraw it;\n" +
  "  only a human withdraws a one-way ask. Answers are read live, so re-run check once it is answered.\n" +
  "  A held ask (blocking or not) holds it until withdrawn: 'eris ask withdraw <id> --note <direction>'.\n" +
  "door R0: a human signs off every R0 door before the run closes: 'eris gate record door-signoff --issue <KEY> --verdict PASS\n" +
  "  --artifact <plan> --evidence \"door: <door>\" --authorized \"<name> asked: <request>\"' (a doctrine: grant never signs a door; past the org's\n" +
  "  prose cutover, each R0 door requires a server-stamped v3 door:signoff mandate stamp for that door and issue; when --head-sha is\n" +
  "  supplied or a committed git artifact is checked in its own checkout, the sign-off commit must be bound to the head; a bleed-reducing\n" +
  "  lift also requires a human grant or direct-root v3 door:signoff mandate stamp for bleed-reducing).";

/** The `@asks` row, one warn line per open ask, and (with `--asks`) the `{"asks":` JSON line. */
function emitAsks(input: CheckInput, open: ReadonlyArray<AskRow>): void {
  const pr = input.asks?.pr;
  const held = open.filter((a) => a.state === "held").length;
  const state = held > 0 ? "held" : open.length === 0 ? "clear" : "open";
  input.out(`@asks\t${state}\t${held > 0 ? held : open.length}`);
  // The id and question are the asker's text: quoted, so a newline cannot forge a failure-block line.
  for (const a of open) input.warn(`ask ${JSON.stringify(a.id)} (${a.state === "held" ? "held, " : ""}${a.door}): ${JSON.stringify(a.question)}`);
  if (input.asks?.json === true) {
    const view = open.map((a) => ({ id: a.id, question: a.question, door: a.door, ...(a.state === "held" ? { state: a.state } : {}), binds: a.binds }));
    input.out(JSON.stringify({ asks: { issue: input.issue, ...(pr !== undefined ? { pr } : {}), state, open: view } }));
  }
}

/** The row naming the earlier policy an issue in flight across a raise is judged on. */
export function grandfatheredRow(g: Grandfathered): string {
  return `@grandfathered\t${g.started_at}\t${g.posture} -> ${g.live_posture}`;
}

/** Whether a SKIPPED receipt stands on the posture alone: no mandate stamp, and no human or repo grant. */
function skippedByDoctrine({ receipt: r, version }: Latest): boolean {
  if (r.verdict !== "SKIPPED" || (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined)) return false;
  return r.authorized === undefined ? version === "v1" : doctrineShaped(r.authorized);
}

/** Monotonic lattice join of `modeSource(policy, gate, p)` across all contributing `profiles`, tracking which profile(s) raised it. */
function effectiveModeSource(
  policy: GateDoctrinePolicy | null | undefined,
  gate: string,
  profiles: ReadonlyArray<string>,
): (GateModeSource & { readonly profile?: string | undefined }) | undefined {
  if (profiles.length === 0) return modeSource(policy, gate);
  if (profiles.length === 1) {
    const s = modeSource(policy, gate, profiles[0]);
    return s === undefined ? undefined : { ...s, profile: profiles[0] };
  }
  let best: (GateModeSource & { readonly profile?: string | undefined }) | undefined = modeSource(policy, gate);
  for (const p of profiles) {
    const s = modeSource(policy, gate, p);
    if (s === undefined) continue;
    if (best === undefined) {
      best = { ...s, profile: p };
      continue;
    }
    const mode = joinGateMode(best.mode, s.mode);
    if (mode !== best.mode) {
      const raised = s.raised === true || best.raised === true ? (true as const) : undefined;
      const key = s.mode === mode ? s.key : best.key;
      const profile = s.mode === mode ? p : best.profile === undefined ? p : `${best.profile}+${p}`;
      best = { key, mode, ...(raised !== undefined ? { raised } : {}), profile };
    }
  }
  return best;
}

/** Judge every named gate, print one row each and the derived rows, and stop with `gate-check-failed` unless all pass. */
export async function checkGates(input: CheckInput): Promise<void> {
  validateTarget(input.gates, input.issue);
  // The asks read depends on nothing below, so it starts now; it is awaited where `@asks` prints.
  const wantAsks = input.gates.some((g) => TERMINAL_GATES.includes(g)) || input.asks?.json === true;
  const asksRead = wantAsks
    ? fetchOpenBlockingAsks(input.ep, input.issue, input.asks?.pr).then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      )
    : undefined;
  const crossed = input.burden === undefined ? undefined : await input.burden.crossing();
  // A receipt read that fails (rate-limited, receipts unseen) must not hide a successful asks read
  // from a `--asks` caller: its `{"asks":` line prints first, then the failure re-raises.
  let listing: ReceiptListingRead;
  let decodedRows: DecodedListedReceipt[];
  let proseCutoverAt: string | undefined;
  let cutNs: bigint | null = null;
  try {
    listing = input.listing !== undefined && (input.expect === undefined || input.expect.length === 0) ? input.listing : await readListing(input);
    assertValidListing(input.issue, listing.invalid, "judge gates fail-open", "running 'eris gate check'");
    decodedRows = listing.receipts.map((row) => unwrap(decodeListedReceipt(row, input.issue)));
    proseCutoverAt = input.proseCutoverAt ?? listing.proseCutoverAt;
    if (proseCutoverAt !== undefined) {
      cutNs = parseTimestampNs(proseCutoverAt);
      if (cutNs === null) {
        stop({
          slug: "gate-contract-mismatch",
          what: `prose_cutover_at on ${input.issue} is not a valid ISO-8601 timestamp`,
          fix: "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.",
          docs: "docs/ERRORS.md#gate-contract-mismatch",
          exit: 3,
        });
      }
    }
  } catch (err) {
    if (asksRead !== undefined && input.asks?.json === true) {
      const res = await asksRead;
      if (res.ok) emitAsks(input, filterBlockingAsks(res.v, { pr: input.asks?.pr, repo: input.asks?.repoTrusted === true ? input.asks.repo : undefined }));
    }
    throw err;
  }
  const latest = new Map<string, Latest>();
  const latestNs = new Map<string, bigint>();
  const floorChecked = input.gates.some((g) => (FLOOR_GATES as readonly string[]).includes(g));
  const contactOwed = input.gates.includes(DEPLOYED) || input.gates.includes(FIRST_CONTACT);
  const forbid = input.forbid ?? [];
  const wanted = new Set<string>([...input.gates, ...forbid, PLAN_REVIEW, ...(contactOwed || floorChecked ? [FIRST_CONTACT] : []), ...(floorChecked ? [...REQUIREMENTS, PARITY, DOOR_SIGNOFF, BLEED_REDUCING] : [])]);
  const classed: { readonly receipt: GateReceipt; readonly atNs: bigint; readonly idx: number }[] = [];
  const doorSignoffs: { readonly latest: Latest; readonly atNs: bigint; readonly idx: number }[] = [];
  const issueReceipts: GateReceipt[] = [];
  const receiptAt = new Map<GateReceipt, string>();
  const gitRepos = new Set<string>();
  for (const [idx, d] of decodedRows.entries()) {
    const r = d.receipt;
    if (r.issue !== input.issue) continue;
    issueReceipts.push(r);
    receiptAt.set(r, d.at);
    if (r.artifact._tag === "git") gitRepos.add(r.artifact.repo);
    if (r.user_impact !== undefined) classed.push({ receipt: r, atNs: d.atNs, idx });
    if (floorChecked && r.gate === DOOR_SIGNOFF) {
      doorSignoffs.push({ latest: { receipt: r, version: d.version, at: d.at, id: d.id }, atNs: d.atNs, idx });
    }
    if (!wanted.has(r.gate)) continue;
    const prevNs = latestNs.get(r.gate);
    if (prevNs === undefined || d.atNs >= prevNs) {
      latest.set(r.gate, { receipt: r, version: d.version, at: d.at, id: d.id });
      latestNs.set(r.gate, d.atNs);
    }
  }
  const mandateActive = input.mandateActive ?? listing.mandateActive;
  const cutOver = cutNs !== null && cutNs <= BigInt(input.now.getTime()) * 1_000_000n;
  const c: Checking = {
    input: {
      ...input,
      issueReceipts: input.issueReceipts ?? issueReceipts,
      receiptAt: input.receiptAt ?? (input.issueReceipts === undefined ? receiptAt : undefined),
      mandateActive,
      proseCutoverAt,
    },
    digests: new Map(),
    fresh: new Map(),
    skills: {},
    gitRepos: [...gitRepos],
  };

  const doctrine = input.doctrine === undefined ? null : input.doctrine.read();
  if (input.doctrine !== undefined && doctrine !== null) {
    const bad = invalidDoctrine(input.doctrine.file, doctrine);
    if (bad !== null) stop(bad);
  }
  const active = activePosture(doctrine);
  const posture = input.applyModes === true ? active : undefined;
  const finalChecked = input.gates.includes(FINAL_GATES);

  const issueList = (c.input.issueReceipts ?? []).filter((r) => r.issue === input.issue);
  const parityOwed = activeReplaces(issueList, c.input.receiptAt ?? new Map(), { issue: input.issue }).size > 0;
  const failing: string[] = [];
  const carried: GateEvidence[] = [];
  const owed: { gate: string; kinds: EvidenceKind[]; lacking: EvidenceKind[] }[] = [];
  const asksRepoLower = input.asks?.repo?.toLowerCase();
  let asksRepoVerified = input.asks?.repoTrusted === true;
  let repoCwdPromise: Promise<string | null> | undefined;
  const targetRepoCwd = (): Promise<string | null> =>
    input.head?.repo === undefined
      ? Promise.resolve(input.cwd)
      : (repoCwdPromise ??= targetRoot(input.g, input.cwd, input.head.repo));
  const writeRun = (cwd: string) => ({ ep: input.ep, g: input.g, cwd, now: input.now, retry: input.writeRetry, pulled: input.pulled, extraSecretRules: input.extraSecretRules });
  const idCol = (id: string | undefined): string => (input.ids === true ? `\t${id ?? "-"}` : "");
  let holdRead: Promise<TierOneHold | null> | undefined;
  const holdOf = async (gate: string): Promise<TierOneHold | null> => {
    if (!TIER_ONE_GATES.includes(gate)) return null;
    const hold = await (holdRead ??= Effect.runPromise(tierOneHold(input)));
    if (hold?.kind !== "empty") return hold;
    input.warn(`WARN ${gate}: whether the change is tier-1 is not checked: ${hold.why}`);
    return null;
  };
  const omitted = input.applyModes === true && finalChecked && !input.gates.includes(PLAN_REVIEW) && !forbid.includes(PLAN_REVIEW);
  const owedHold = omitted ? await holdOf(PLAN_REVIEW) : null;
  const gates = owedHold?.kind === "crossed" || owedHold?.kind === "ambiguous" ? [...input.gates, PLAN_REVIEW] : input.gates;
  if (owedHold?.kind === "unread") input.warn(`WARN ${PLAN_REVIEW}: whether this profile owes it is not checked: ${owedHold.why}`);
  const activeProfiles = input.profiles !== undefined && input.profiles.length > 0 ? input.profiles : input.profile !== undefined ? [input.profile] : [];
  for (const gate of gates) {
    const source = effectiveModeSource(posture?.policy, gate, activeProfiles);
    const mode = source?.mode ?? "on";
    if (mode === "once-at-end" && gate !== FINAL_GATES && !finalChecked) {
      input.out(`${gate}\tdeferred\t-${idCol(undefined)}`);
      continue;
    }
    let l = latest.get(gate);
    let s = await statusOf(c, l, doctrine);
    const postureSkip = s.status === "skipped" && l !== undefined && !hasValidSkipMandateStamp(l.receipt, input.issue) && !isHumanGrant(l.receipt.authorized);
    const hold = mode === "off" || postureSkip || !input.gates.includes(gate) ? await holdOf(gate) : null;
    if (hold !== null) {
      const off = !input.gates.includes(gate) ? `this profile leaves ${gate} out, but ${hold.why}` : `${active === undefined ? "the doctrine" : `doctrine ${active.slug}`} sets ${modeSource(active?.policy, gate)?.key ?? `gates.${gate}`}: off, but ${hold.why}`;
      if (postureSkip) s = { status: "doctrine-stale", why: off };
      else if (s.status === "missing") s = { ...s, why: off };
    }
    if (hold === null && posture !== undefined && source?.raised === true && l !== undefined && s.status === "skipped" && skippedByDoctrine(l)) {
      s = { status: "doctrine-stale", why: `doctrine:${posture.slug} does not skip ${gate} on the ${source.profile ?? input.profile} profile: it sets ${source.key}: ${mode}; run the gate and record it` };
    }
    if (mode === "off" && hold === null && !(gate === PARITY && parityOwed) && posture !== undefined && input.doctrine !== undefined && (s.status === "missing" || s.status === "doctrine-stale")) {
      const key = source?.key ?? `gates.${gate}`;
      // Past the cutover the store refuses a doctrine: skip; the org's policy is the authority.
      if (cutOver) {
        input.out(`${gate}\tskipped\torg policy ${posture.slug} sets ${key}: off${idCol(undefined)}`);
        continue;
      }
      const reason = `doctrine ${posture.slug} sets ${key}: off`;
      if (input.readOnly === true) {
        input.out(`${gate}\tskipped\t${reason}${idCol(undefined)}`);
        continue;
      }
      const written = await skipGate(writeRun(input.cwd), {
        gate,
        issue: input.issue,
        artifact: input.doctrine.file,
        reason,
        authorized: `${DOCTRINE_GRANT}${posture.slug}`,
        doctrine: input.doctrine.file,
        actor: doctrineActor(posture),
      });
      input.warn(`doctrine: recorded ${gate} SKIPPED as ${written.receipt.actor} (${written.commentId})`);
      l = { receipt: written.receipt, version: "v2", at: written.receipt.recorded_at, id: written.commentId };
      latest.set(gate, l);
      s = await statusOf(c, l, doctrine);
    }
    if (input.applyModes === true && gate === DEFINE_FUTURE_GATE && (s.status === "missing" || s.status === "doctrine-stale")) {
      const roots = await issueRoots(c);
      if (noErisYamlSkipBlocker(roots, gate) === null) {
        const top = roots[0]!;
        const reason = `repo ${basename(top)} has no root eris.yaml (no eris estate)`;
        if (input.readOnly === true) {
          input.out(`${gate}\tskipped\t${reason}${idCol(undefined)}`);
          continue;
        }
        const doctrinePath =
          input.doctrine === undefined || doctrine === null
            ? undefined
            : resolve(top, input.doctrine.file) === resolve(input.cwd, input.doctrine.file)
              ? input.doctrine.file
              : resolve(input.cwd, input.doctrine.file);
        const written = await skipGate(writeRun(top), {
          gate,
          issue: input.issue,
          artifact: gitMetadataArtifact(top),
          reason,
          authorized: NO_ERIS_YAML_GRANT,
          ...(doctrinePath !== undefined ? { doctrine: doctrinePath } : {}),
          actor: NO_ERIS_YAML_GRANT,
        });
        input.warn(`profile: recorded ${gate} SKIPPED as ${written.receipt.actor} (${written.commentId})`);
        l = { receipt: written.receipt, version: "v2", at: written.receipt.recorded_at, id: written.commentId };
        latest.set(gate, l);
        s = await statusOf(c, l, doctrine);
      }
    }
    const r = l?.receipt;
    if (gate === FINAL_GATES && s.status === "pass" && r !== undefined) {
      const slice = await sliceGap(input, r);
      if (slice.kind === "other") s = { status: "other-branch", why: slice.why };
      else if (slice.kind === "unchecked") input.warn(`WARN ${gate}: which branch it was recorded for is not checked: ${slice.why}`);
    }
    input.out(`${gate}\t${s.status}\t${r?.verdict ?? "-"}${idCol(l?.id)}`);
    if (s.why !== undefined) input.warn(`WARN ${gate}: ${s.status}: ${s.why}`);
    if (FAILING.has(s.status)) failing.push(`${gate} (${s.status})`);
    if (s.status === "pass" && r !== undefined) {
      carried.push(...r.evidence);
      if (
        asksRepoLower !== undefined &&
        !asksRepoVerified &&
        ((r.artifact._tag === "git" && r.artifact.repo.toLowerCase() === asksRepoLower) ||
          r.evidence.some((e) => isGateReviewReportEvidence(e) && e.report.target.repo.toLowerCase() === asksRepoLower))
      ) {
        asksRepoVerified = true;
      }
      const kinds = s.bytes === undefined ? [] : owedBy(gate, s.bytes);
      if (kinds.length > 0) owed.push({ gate, kinds, lacking: unmet(kinds, r.evidence) });
    }
  }
  for (const gate of forbid) {
    const l = latest.get(gate);
    const r = l?.receipt;
    input.out(`${gate}\t${r === undefined ? "absent" : "forbidden"}\t${r?.verdict ?? "-"}${idCol(l?.id)}`);
    if (r !== undefined) failing.push(`${gate} (forbidden: this profile never records it)`);
  }

  const burdenLine = (input.burden !== undefined && crossed !== undefined) || owed.length > 0;
  if (burdenLine) {
    const required = new Set<EvidenceKind>();
    const missing = new Set<EvidenceKind>();
    if (input.burden !== undefined && crossed !== undefined) {
      const { rubric } = input.burden;
      const stray = Object.keys(rubric.surfaces).filter((s) => !crossed.known.includes(s));
      if (stray.length > 0) input.warn(`WARN burden: rubric surface(s) no discover.paths claim names: ${stray.join(", ")}`);
      const kinds = burdenOf(rubric, crossed.surfaces);
      const lacking = unmet(kinds, carried);
      for (const k of kinds) required.add(k);
      for (const k of lacking) missing.add(k);
      if (lacking.length > 0) input.warn(`WARN burden: ${crossed.changed.length} changed path(s) cross ${crossed.surfaces.join(", ")}; no passing receipt carries ${lacking.join(", ")}`);
    }
    for (const o of owed) {
      for (const k of o.kinds) required.add(k);
      for (const k of o.lacking) missing.add(k);
      if (o.lacking.length > 0) input.warn(owedWarning(o.gate, o.lacking));
    }
    const req = [...required].sort();
    const miss = [...missing].sort();
    input.out(`burden\t${miss.length === 0 ? "pass" : "unmet"}\t${req.join(",") || "-"}`);
    if (miss.length > 0) failing.push(`burden (unmet: ${miss.join(", ")})`);
  }

  // Keyed on the gate the caller checks, not on whether a deploy happened: the fix for a rejected
  // delivery, or a second change on a live issue, must also merge before it can record a good one.
  const ingress = anyDeclaredIngress(issueList, { issue: input.issue }).size > 0;
  if (ingress && (contactOwed || floorChecked)) {
    const contact = latest.get(FIRST_CONTACT);
    const judged = await statusOf(c, contact, doctrine);
    const status = judged.status === "pass" || contactOwed ? judged.status : "deferred";
    if (!input.gates.includes(FIRST_CONTACT)) input.out(`${FIRST_CONTACT}\t${status}\t${contact?.receipt.verdict ?? "-"}${idCol(contact?.id)}`);
    if (status === "deferred") input.warn(`${FIRST_CONTACT}: owed after the deploy; 'eris gate check --issue ${input.issue} --gates ${DEPLOYED}' fails until it passes`);
    else if (status !== "pass") failing.push(`declared ingress: ${FIRST_CONTACT} (${status}${judged.why !== undefined ? `: ${judged.why}` : ""})`);
  }

  if (floorChecked) {
    classed.sort((a, b) => (a.atNs < b.atNs ? -1 : a.atNs > b.atNs ? 1 : a.idx - b.idx));
    const { cls: claimed, ignored } = effectiveClass(
      classed.map((x) => x.receipt),
      { issue: input.issue, receiptAt, proseCutoverAt, requireMandate: mandateActive === true },
    );
    for (const i of ignored) {
      const whyIgnored =
        i.reason === "prose-grant-retired"
          ? "prose grant retired at cutover (requires v3 gate:lower_impact mandate stamp)"
          : i.reason === "mandate-scope-mismatch"
            ? "v3 mandate stamp does not cover gate:lower_impact for this class/issue"
            : "without --authorized";
      input.warn(`WARN ${i.gate} receipt lowers ${input.issue} from ${i.from} to ${i.to} ${whyIgnored}; ignored`);
    }
    let change: Awaited<ReturnType<NonNullable<CheckInput["changeImpact"]>>> = null;
    if (input.changeImpact !== undefined) {
      const repoCwd = await targetRepoCwd();
      const explicitHead = input.head?.headSha;
      if (repoCwd === null) {
        failing.push(`@impact unresolved: cannot compute change impact for --repo ${input.head!.repo} (no checkout here or in ~/.eris/clones.json)`);
      } else if (explicitHead !== undefined && !/^[0-9a-f]{40}$/i.test(explicitHead)) {
        failing.push(`@impact unresolved: --head-sha '${explicitHead.slice(0, 40)}' is not a full 40-hex commit sha`);
      } else {
        change =
          (await input.changeImpact({
            cwd: repoCwd,
            base: input.head?.base ?? "origin/main",
            ...(explicitHead !== undefined ? { headSha: explicitHead.toLowerCase() } : {}),
            env: input.g.env,
          })) ?? null;
      }
    }
    const impact =
      change === null
        ? undefined
        : judgeImpact(change, claimed, issueList, issueList, c.input.receiptAt ?? new Map(), {
            issue: input.issue,
            proseCutoverAt,
            requireMandate: mandateActive === true,
          });
    if (change !== null && impact !== undefined) {
      input.out(`@impact\t${impact.status}\t${change.floor ?? "-"}`);
      failing.push(...impact.failing);
    }
    const undeclaredParity = change === null ? [] : undeclaredReplaces(change, issueList, c.input.receiptAt ?? new Map(), { issue: input.issue });
    if (undeclaredParity.length > 0) {
      input.out(`@parity\tundeclared\t${undeclaredParity.join(",")}`);
      failing.push(`@parity undeclared: the change replaces target(s) no receipt declares: ${undeclaredParity.join(", ")}`);
    }
    const cls = impact === undefined ? claimed : impact.held;
    if (cls === undefined) {
      if (parityOwed) {
        const parity = latest.get(PARITY);
        const judged = await statusOf(c, parity, doctrine);
        if (!input.gates.includes(PARITY)) input.out(`${PARITY}\t${judged.status}\t${parity?.receipt.verdict ?? "-"}${idCol(parity?.id)}`);
        if (judged.status !== "pass") {
          failing.push(`declared replacement: ${PARITY} (${judged.status}${judged.why !== undefined ? `: ${judged.why}` : ""})`);
        }
      }
      input.out("@floor\tunclassified\t-");
      failing.push("no user-impact class proposed (apply user-impact@1 and record understand-scope with --impact U0|U1|U2|U3)");
    } else {
      const passing = new Set<string>();
      const statuses = new Map<string, GateStatus>();
      const whys = new Map<string, string>();
      const candidates: readonly string[] = parityOwed ? [...REQUIREMENTS, PARITY] : REQUIREMENTS;
      for (const req of candidates) {
        const judged = await statusOf(c, latest.get(req), doctrine);
        statuses.set(req, judged.status);
        if (judged.status === "incomplete" && judged.why !== undefined) whys.set(req, judged.why);
        if (judged.status === "pass") passing.add(req);
      }
      // Each requirement of the class reads as its own row; one already named in the gates printed above.
      const raise = active?.policy?.user_impact?.[cls];
      const required: string[] = [...requirementsFor(cls, raise), ...(parityOwed ? [PARITY] : [])];
      // A page change owes a driven page: a log alone cannot show a browser ran.
      const e2e = latest.get("e2e")?.receipt;
      if (required.includes("e2e") && e2e !== undefined && passing.has("e2e") && !e2e.evidence.some(isGateMediaEvidence)) {
        const repoCwd = await targetRepoCwd();
        if (repoCwd === null) {
          const why = `cannot verify frontend roots for --repo ${input.head!.repo}: no checkout here or in ~/.eris/clones.json`;
          passing.delete("e2e");
          statuses.set("e2e", "unresolved");
          whys.set("e2e", why);
          input.warn(`WARN e2e: unresolved: ${why}`);
        } else {
          const touch = await frontendTouch(input.g, repoCwd, input.head?.base ?? "origin/main", input.head?.headSha);
          if (touch.paths.length > 0) {
            const more = touch.paths.length > 3 ? ", ..." : "";
            const why =
              `the change touches frontend root(s) ${touch.roots.join(", ")} (${touch.paths.slice(0, 3).join(", ")}${more}); ` +
              "record e2e again from a browser run, with its --screenshot or --video";
            passing.delete("e2e");
            statuses.set("e2e", "incomplete");
            whys.set("e2e", why);
            input.warn(`WARN e2e: incomplete: ${why}`);
          }
        }
      }
      for (const req of required) {
        if (input.gates.includes(req)) continue;
        const reqLatest = latest.get(req);
        input.out(`${req}\t${statuses.get(req)}\t${reqLatest?.receipt.verdict ?? "-"}${idCol(reqLatest?.id)}`);
      }
      const lacking = required.filter((req) => !passing.has(req));
      input.out(`@floor\t${lacking.length === 0 ? "pass" : "unmet"}\t${cls}`);
      const raisedBy = requirementsFor(cls, raise).length > requirementsFor(cls).length ? ` (raised by doctrine ${active?.slug})` : "";
      if (lacking.length > 0) failing.push(`${cls} floor unmet${raisedBy}: ${lacking.map((req) => `${req} (${statuses.get(req)}${whys.has(req) ? `: ${whys.get(req)}` : ""})`).join(", ")}`);
      const ladder = input.ladder;
      if (ladder !== undefined) {
        const bleedLatest = latest.get(BLEED_REDUCING);
        const bleedStatus = bleedLatest === undefined ? "missing" : (await statusOf(c, bleedLatest, doctrine)).status;
        let bleedGap =
          bleedLatest === undefined
            ? "missing"
            : humanGrantGap(bleedLatest, bleedStatus, {
                issue: input.issue,
                expectedScope: doorSignoffScope(BLEED_REDUCING, input.issue),
                proseCutoverAt,
                requireMandate: mandateActive === true,
              });
        if (bleedGap === null && bleedLatest !== undefined) {
          bleedGap = await r0SignoffHeadGap(c, bleedLatest);
        }
        if (bleedLatest !== undefined && bleedStatus === "pass" && bleedGap !== null) {
          input.warn(
            `WARN ${BLEED_REDUCING}: ignored (${bleedGap}); lifting a door requires a head-bound human --authorized grant or direct-root v3 door:signoff mandate stamp for ${BLEED_REDUCING}`,
          );
        }
        const bleedReducing = bleedGap === null;
        const allDoors = doorRungs({
          ladder: ladder.read(),
          policy: active?.policy,
          posture: active?.slug,
          u: cls,
          crossings: crossed?.surfaces ?? [],
          bleedReducing,
        });
        const d = allDoors.reduce((a, b) => (RUNGS.indexOf(b.rung) < RUNGS.indexOf(a.rung) ? b : a));
        const r0Doors = allDoors.filter((x) => x.rung === "R0");
        const doorLabel = r0Doors.length > 1 ? r0Doors.map((x) => x.door).join(",") : d.door;
        input.out(`@door\t${d.rung}\t${doorLabel}`);
        const emitDoorWarn = (entry: typeof d) => {
          const how = `${entry.liftedBy !== undefined ? `, lifted by ${entry.liftedBy}` : ""}${entry.cappedBy !== undefined ? `, capped by ${entry.cappedBy}` : ""}`;
          input.warn(`door: ${entry.door} at ${entry.rung} (${RUNG_MEANS[entry.rung]}); ladder states ${entry.stated}${how}`);
        };
        if (r0Doors.length > 1) {
          for (const r0 of r0Doors) emitDoorWarn(r0);
        } else {
          emitDoorWarn(d);
        }
        if (r0Doors.length > 0) {
          doorSignoffs.sort((a, b) => (a.atNs < b.atNs ? -1 : a.atNs > b.atNs ? 1 : a.idx - b.idx));
          const orderedSignoffs = doorSignoffs.map((x) => x.latest);
          const latestSignoff = latest.get(DOOR_SIGNOFF);
          const judgedCache = new Map<Latest, Judged>();
          const judgeSignoff = async (s: Latest | undefined): Promise<GateStatus> => {
            if (s === undefined) return "missing";
            let j = judgedCache.get(s);
            if (j === undefined) {
              j = await statusOf(c, s, doctrine);
              judgedCache.set(s, j);
            }
            return j.status;
          };
          for (const r0 of r0Doors) {
            const signoff = signoffForDoor(orderedSignoffs, latestSignoff, r0.door, input.issue);
            const why = humanGrantGap(signoff, await judgeSignoff(signoff), {
              issue: input.issue,
              expectedScope: doorSignoffScope(r0.door, input.issue),
              proseCutoverAt,
              requireMandate: mandateActive === true,
            });
            const doorGap = why === null && signoff !== undefined ? r0SignoffDoorGap(signoff.receipt, r0.door) : null;
            const headGap = why === null && doorGap === null && signoff !== undefined ? await r0SignoffHeadGap(c, signoff) : null;
            if (why !== null) {
              const need =
                why === "prose-grant-retired" || why === "mandate-scope-mismatch"
                  ? `a v3 door:signoff mandate stamp for ${r0.door}`
                  : "a human --authorized grant";
              failing.push(`door R0 (${r0.door}): no passing ${DOOR_SIGNOFF} receipt with ${need} (${why})`);
            } else if (doorGap !== null) {
              failing.push(`door R0 (${r0.door}): ${DOOR_SIGNOFF} receipt ${doorGap}`);
            } else if (headGap !== null) {
              failing.push(`door R0 (${r0.door}): ${DOOR_SIGNOFF} receipt is not bound to the target head (${headGap})`);
            }
          }
        }
      }
    }
  }

  const defaultSurfaceBar: SurfaceBar = {
    wider: async (span) => {
      const repoCwd = await targetRepoCwd();
      if (repoCwd === null) {
        return [`no checkout of ${input.head!.repo} here or in ~/.eris/clones.json; a human signs the remediation diff`];
      }
      return gitSurfaceBar(input.g, repoCwd, input.registry !== undefined ? { registry: input.registry } : undefined).wider(span);
    },
  };
  const remediation = await remediateRow(
    stateOf(input.issue, listing.receipts, { proseCutoverAt, requireMandate: mandateActive === true }),
    input.surfaceBar ?? defaultSurfaceBar,
  );
  if (remediation !== undefined) {
    input.out(`@remediate\t${remediation.status}\t${remediation.round}`);
    for (const why of remediation.why) input.warn(`WARN @remediate: ${remediation.status}: ${why}`);
    if (remediation.status === "violated" || remediation.status === "hand-off") failing.push(`@remediate (${remediation.status}: ${remediation.why.join("; ")})`);
  }

  if (asksRead !== undefined) {
    const res = await asksRead;
    if (!res.ok) throw res.e;
    const open = filterBlockingAsks(res.v, { pr: input.asks?.pr, repo: asksRepoVerified ? input.asks?.repo : undefined });
    emitAsks(input, open);
    const named = (rows: ReadonlyArray<AskRow>) => rows.map((a) => `${a.id} ${JSON.stringify(a.question)}`).join(", ");
    const blocking = open.filter((a) => a.state !== "held");
    const held = open.filter((a) => a.state === "held");
    if (blocking.length > 0) failing.push(`open blocking ask(s): ${named(blocking)}`);
    if (held.length > 0) failing.push(`held ask(s): ${named(held)}`);
  }

  if (failing.length > 0) {
    precondition("gate-check-failed", `${failing.length} of ${gates.length + forbid.length + (burdenLine ? 1 : 0)} gate(s) do not pass on ${input.issue}: ${failing.join(", ")}`, CHECK_FIX);
  }
}
