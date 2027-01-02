/**
 * unlock.ts — `eris gate check --unlock <merge|deploy|effect>` and `gate ci`'s unlock leg: whether
 * a one-way action on the registered surfaces a change crosses may proceed without a human.
 *
 * The bar for each crossed surface is the repo's `one_way_unlock.<action>`, read from the registry at
 * the merge-base so a PR never sets its own bar, ∪ the active posture's `signoff.raise` (doctrine
 * only raises) ∪, for a merge under a posture with a `review` block, the review gates
 * `unlockReviewGates` resolves (the funnel `eris acp review` uses too) ∪ `posture-check`. A surface that does not list `<action>` stays human-signed, whatever
 * the posture raises. It unlocks when:
 *
 *   the posture sets `signoff.unlock: on`;
 *   every bar gate's latest receipt passes and is bound to the PR head: its `git` artifact's commit is
 *     the head, or an ancestor of it with only gate notes changed and no merge since (git.ts `commitBoundToHead`), or one
 *     whose judgement a merge of the verified target left as it was (landing.ts `gateBoundToHead`), and it was
 *     made against all the change is held to here (landing.ts `unjudgedCrossing`);
 *     a review gate (`isReviewGate`) passes only on a review-report@1, qualified or not; a qualifier
 *     this build cannot judge never passes, and review-report evidence reads blocking unless `reviews`
 *     is supplied; an external review gate (`EXTERNAL_REVIEW_GATES`, `linear-review`) carries no
 *     report: it binds to the head and pull request through its one `pr: <N> @ <sha>` evidence line
 *     (requiring `--pr <N>`), and takes only the `:clean` qualifier;
 *     a passing review that names other surfaces only leaves this one to the newest earlier review that
 *     speaks of it, which stands (`@carried`) while nothing of the surface changed since (`carriedReview`);
 *   the surface's ledger issue holds a passing `audit-surfaces` receipt younger than `audit_ttl`, fewer
 *     than `change_budget` `unlocked-<action>` receipts since it, and an announcement for this head
 *     (or `--announce` writes it now, re-reading the lock first);
 *   the surface is not locked;
 *   no hard rule applies: a deploy to a system another owner holds, or a data-destroying effect,
 *     never unlocks (constants, never config);
 *   the diff touches no governance file (the registry, a registered vocabulary or a registered review
 *     skill, either side) unless committed `HEAD` monotone proves it strictly tighter with no
 *     uncommitted governance edits (zero wider rows across every scope, at least one tighter row on
 *     `surface`, `vocabulary`, or `review-skill`, no `review-skill` `entry` registration, no newly
 *     added surface configuring `one_way_unlock`, `ledger`, or thresholds looser than defaults, no
 *     zero-class/non-class new vocabulary or checklist, and positive repo-relative added globs).
 *     The monotone rows against the merge-base are always printed, and every affected base surface's
 *     lock and `signoff.two-way: human` / readable doctrine still apply; any wider row (with no human
 *     `surface-widen` receipt naming it as its own reason) or non-tighter governance edit keeps the
 *     action human-signed.
 *
 * A surface that links external doors (`entrypoints:`, merge-base registry) is also crossed, on a merge, by
 * a change one of its doors reaches (`GateDefaults.changeImpact`'s `doors`): it prints `@reach`, checks
 * that surface's lock on every merge (including two-way), and on a one-way merge adds that surface's bar
 * (its baseline and budget stay with changes to its own paths). A review gate in that bar passes on a report for
 * the reached surface, or, when none ever named it, on the reviews of the crossed surfaces that own every changed
 * file behind its doors (`coveredReview`, printed `@covered`). A linked door the change removes or alters
 * makes the merge one-way. A registry that links doors with no `changeImpact`, or a link no side declares,
 * refuses (`gate-unlock-unresolved`).
 *
 * A merge first reads the change's door (`mergeDoor`): the bar is for one-way doors only. Non-skipped
 * `define-future` receipts must carry PR-range provenance (`defineFutureBoundToPr`): either a
 * committed `git` artifact matching the repo on a commit of this PR (`fork..head`), or a verified
 * `file` artifact (such as `<git-dir>/eris/...`) carrying a `recorded-at:` evidence line matching the
 * repo on a commit of this PR (`fork..head`). `understand-scope` receipts carrying a held
 * `one-way-door` trigger (inline or in verified artifact bytes, monotonically across history) raise
 * `@door` to `one-way` even when `define-future` is empty and `user_impact` is `U1`, and fail closed
 * on tampered digests, failing/unauthorized verdicts, unverifiable artifact bytes, or unbound
 * receipts (`understandScopeBound`). File-backed `PASS`/`AMENDED` `understand-scope` receipts
 * carrying `user_impact` use `understandScopeBound` for PR-range validity, while lowering a prior
 * class still requires strict head-binding (`commitBoundToHead` on `recorded-at:`). `SKIPPED`
 * receipts, other `user_impact` receipts, and `surface-widen` receipts stay strictly bound to the
 * PR head (`boundToHead`). Stale or unbound receipts fail closed to
 * one-way / uncovered while earlier `define-future` history, `understand-scope` `one-way-door`
 * triggers, and guarded `U2`/`U3` classes remain monotonic. A two-way merge prints `@door two-way` and `@unlock not-needed`
 * unless it carries a non-tighter governance diff, a crossed or reached surface is locked, doctrine cannot
 * be read or has no active posture, or the posture holds two-way doors for a human. Hard rules run before
 * any `not-needed` return, including when no surface, governance file, or linked door is crossed. A one-way
 * merge whose `adversarial-review` has no receipt bound to the head prints, on the human path only, the
 * `@dispatch` row that launches that review loop (`REVIEW_DISPATCH`), so the merging actor runs it;
 * likewise a bar `linear-review` prints the `eris gate linear-review` row (`LINEAR_REVIEW_DISPATCH`).
 * A review that covers the head (recorded at it, or bound to it), or naming no commit, is never re-dispatched.
 *
 * A merge that crosses any of these, or is judged from a base off origin's default branch, also reads which other open pull requests own commits in its range
 * (`readContained`): each prints `@contains`, and one, or a listing `gh` cannot give, keeps the merge
 * human-signed whatever its door, since this issue's receipts say nothing of that pull request's. A
 * checkout with no hosted origin, and no repo named by the caller, has none to read.
 *
 * Anything short of that falls back to a human: the issue's latest `door-signoff` signs it when it
 * passes with a human `--authorized` grant (never `doctrine:`), is bound to the PR head as a bar gate
 * is, carries a `door: <action>` evidence line (plus `hard-rule: <id>` when overriding a hard rule);
 * else `gate-unlock-human`, naming every reason.
 */

import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  activePosture,
  effectiveAsk,
  AUDIT_TTL,
  DEFAULT_AUDIT_TTL,
  DEFAULT_CHANGE_BUDGET,
  DEFINE_FUTURE_GATE,
  type DoctrinePolicy,
  EXTERNAL_REVIEW_GATES,
  type DoctrineRead,
  GATE_INLINE_KINDS,
  GATE_RECEIPT_SCHEMA_V3,
  GATE_REVIEW_EFFORTS,
  GATES_POLICY_FILE,
  GATES_POLICY_MAX_BYTES,
  type GatesPolicyFile,
  type GatesPolicyReceiptReq,
  gatesPolicyIssuesText,
  type GateActor,
  type GateArtifact,
  type GateReceipt,
  type GateReviewEffort,
  type GateReviewReportEvidence,
  type GatesEndpoint,
  GUARDED_CLASSES,
  decodeListedReceipt,
  doorSignoffScope,
  hasValidSkipMandateStamp,
  invalidDoctrine,
  isAtOrAfterCutover,
  isBlankGrant,
  isGateReviewReportEvidence,
  isHumanGrant,
  isValidTargetRepo,
  LINEAR_REVIEW_GATE,
  linearReviewHead,
  type ListedReceipt,
  listReceipts,
  type MatchedGatesPolicyRule,
  matchGatesPolicy,
  parseTimestampMs,
  policyHash,
  RAISE_ALL,
  type SurfacesFile,
  type RetryOpts,
  resolveReviewMechanism,
  retryRateLimited,
  sha256Hex,
  U_CLASSES,
  type UClass,
  unionGatesPolicyMatches,
  unlockReviewGates,
  validateGatesPolicyYaml,
} from "eris/gates-contract";
import { isCheckedBranch, recordedAtOf } from "./artifact";
import { targetChanges } from "./burden";
import { badDigest, type CheckInput, type Checking, humanGrantGap, type Judged, judgeReports, type Latest, listingReceiptsWithAt, openFindings, readListing, recordedBytes, statusOf } from "./check";
import { ONE_WAY_DOOR_TRIGGER, parseTriggerLines, SCOPE_GATE } from "./ci";
import { assertValidListing, precondition, stop, unwrap } from "./failure";
import { baseGap, onDefaultBranch, originHost, readContained } from "./contained";
import { effectiveClass, lowerImpactGrantGap } from "./floor";
import { changedPaths, type CommitBound, commitBoundToHead, forkOf, type Git, isAncestor, isCleanMerge, ok, originSlug, repoRoot, revParse, run, shellQuote, soleMergeBase, untrackedFiles } from "./git";
import type { ChangeImpact, ChangeImpactRequest, GateDefaults, GateReviews, ReceiptLink } from "./index";
import { barPaths, gateBoundToHead, gatesPolicyGovernancePaths, governancePaths, judgedBy, type Landing, linkedDoors, registryAt, surfaceReviewGap, unjudgedCrossing } from "./landing";
import { DOOR_SIGNOFF, doorRung } from "./ladder";
import { type AnnouncedSurface, announceUnlocked, assertOpenLedgerIntegrity, budgetSlotStatus, countUnlocked, type LockCheckSurface, lockState, matchingAnnouncements, monDd, UNLOCKED_GATES, type UnlockAction } from "./ledger";
import { doorSignoffMandateCommands, proseCutoverState, SURFACE_WIDEN } from "./mandate";
import { assertRegularGovernanceTree, changedBetween, classifyMonotone, type Dim, isStrictlyTighterGovernance, named, readMonotoneSides, rowLine, type Signoff, uncovered } from "./monotone";
import { type MatchedSurface, matchSurfaces, surfacesInvalid, vocabularyPath } from "./registry";
import { evidenceLines } from "./shape";

export { linkedDoors, registryAt, SURFACE_WIDEN, UNLOCKED_GATES, type UnlockAction };

/** Every bar holds posture-check: the diff itself passed the surface posture gate. */
export const ALWAYS_UNLOCK_GATES = ["posture-check"] as const;

/** The gate an audit-surfaces baseline is recorded under, on the surface's ledger issue. */
export const AUDIT_GATE = "audit-surfaces";

/** An effect kind with any of these segments destroys data, so it never unlocks. */
export const DATA_DESTROYING = ["drop", "delete", "truncate", "destroy", "purge", "wipe"] as const;

/** The id a sign-off names to override the hard rule on `action` (`hard-rule: <id>`). */
export const HARD_RULE_IDS = { deploy: "foreign-deploy", effect: "data-destroying-effect" } as const;

/** The qualifier that requires a strict `PASS`: an `AMENDED` pass is not clean. */
export const CLEAN_QUALIFIER = "clean";

/** The gate whose receipt names the change's door (`door: one-way (+1 -0 ~1)`). */
export const DEFINE_FUTURE = DEFINE_FUTURE_GATE;

/** The review loop a one-way merge dispatches when its bar lacks it. */
export const REVIEW_DISPATCH = { gate: "adversarial-review", loop: "adversarial-review", runtime: "opencode", pool: "neon" } as const;

/** The external Linear Review a one-way merge dispatches when its bar holds `linear-review` without a passing head-bound receipt. */
export const LINEAR_REVIEW_DISPATCH = { gate: LINEAR_REVIEW_GATE } as const;

/** The `eris gate linear-review` command a missing Linear Review on a one-way merge dispatches; `<N>` when the PR is not known. */
export function linearReviewDispatch(issue: string, pr: number | undefined): string {
  return `eris gate linear-review --issue ${issue} --pr ${pr ?? "<N>"}`;
}

export interface MergeDoor {
  readonly door: "one-way" | "two-way";
  /** What decided it: `define-future`, `define-future <status>`, `understand-scope (one-way-door)`, `understand-scope <status>`, `rung <R> (<class>)` or `unclassified`. */
  readonly source: string;
}

/**
 * The door of a merge. Every signal can only close it, so it reads two-way only when all say
 * two-way.
 */
export function mergeDoor(input: {
  readonly defineFuture: { readonly receipt: GateReceipt; readonly status: string; readonly bytes?: Uint8Array | undefined } | undefined;
  /** Every define-future receipt on the issue, with the bytes it was recorded over (null: none verifies; a skip records none). */
  readonly defineFutures?: ReadonlyArray<{ readonly receipt: GateReceipt; readonly bytes: Uint8Array | null }> | undefined;
  /** Latest understand-scope receipt on the issue, its verified status, and its verified artifact bytes (null: unverified). */
  readonly understandScope?: { readonly receipt: GateReceipt; readonly status: string; readonly bytes?: Uint8Array | null | undefined } | undefined;
  /** Every understand-scope receipt on the issue, with its recorded bytes (null: none verifies; a skip records none) and whether any evidence digest failed. */
  readonly understandScopes?: ReadonlyArray<{ readonly receipt: GateReceipt; readonly bytes: Uint8Array | null; readonly badDigest?: boolean | undefined }> | undefined;
  readonly classed: ReadonlyArray<GateReceipt>;
  /** Pre-resolved head-bound effective class (when supplied, overrides `effectiveClass(classed)`). */
  readonly effectiveUClass?: { readonly cls: UClass | undefined; readonly stale?: boolean | undefined } | undefined;
  /** Optional issue key, store timestamp map, cutover instant, and Mandate enforcement forwarded when falling back to `effectiveClass(classed)`. */
  readonly issue?: string | undefined;
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly requireMandate?: boolean | undefined;
  readonly policy: DoctrinePolicy | null | undefined;
  readonly posture: string | undefined;
  readonly crossings: ReadonlyArray<string>;
  /** Linked external doors (`entrypoints:`) whose declaration the change removes or alters. */
  readonly changedDoors?: ReadonlyArray<string> | undefined;
}): MergeDoor {
  if ((input.changedDoors ?? []).length > 0) return { door: "one-way", source: `entrypoint changed ${[...input.changedDoors!].sort().join(",")}` };
  const df = input.defineFuture?.status === "skipped" ? undefined : input.defineFuture;
  if (df !== undefined) {
    if (df.status !== "pass") return { door: "one-way", source: `${DEFINE_FUTURE} ${df.status}` };
    const delta = df.bytes === undefined ? null : targetChanges(df.bytes);
    if (delta?.kind === "invalid") return { door: "one-way", source: `${DEFINE_FUTURE} delta invalid` };
    if (delta !== null && delta.remove + delta.change > 0) return { door: "one-way", source: `${DEFINE_FUTURE} delta (-${delta.remove} ~${delta.change})` };
    if (doorLines(df.receipt).some(oneWayDoorLine)) return { door: "one-way", source: DEFINE_FUTURE };
  }
  for (const h of input.defineFutures ?? []) {
    if (h.bytes === null) return { door: "one-way", source: `${DEFINE_FUTURE} history unverified` };
    const delta = targetChanges(h.bytes);
    if (delta?.kind === "invalid") return { door: "one-way", source: `${DEFINE_FUTURE} history invalid` };
    if (delta !== null && delta.remove + delta.change > 0) return { door: "one-way", source: `${DEFINE_FUTURE} history (-${delta.remove} ~${delta.change})` };
    if (doorLines(h.receipt).some(oneWayDoorLine)) return { door: "one-way", source: `${DEFINE_FUTURE} history` };
  }
  const matchingScope = (r: GateReceipt): boolean =>
    r.gate === SCOPE_GATE && (input.issue === undefined || r.issue === input.issue);
  const scope =
    input.understandScope !== undefined &&
    input.understandScope.status !== "skipped" &&
    matchingScope(input.understandScope.receipt)
      ? input.understandScope
      : undefined;
  const scopeHistory = (input.understandScopes ?? []).filter((h) => matchingScope(h.receipt));
  if (scope !== undefined) {
    if (scope.status === "bad-digest" || hasBadInlineDigest(scope.receipt)) {
      return { door: "one-way", source: `${SCOPE_GATE} bad-digest` };
    }
    if (scope.receipt.verdict !== "SKIPPED" && scopeHasOneWayDoorTrigger(scope.receipt, scope.bytes ?? undefined)) {
      return { door: "one-way", source: `${SCOPE_GATE} (${ONE_WAY_DOOR_TRIGGER})` };
    }
  }
  for (const h of scopeHistory) {
    if (h.badDigest === true || hasBadInlineDigest(h.receipt)) {
      return { door: "one-way", source: `${SCOPE_GATE} history bad-digest` };
    }
    if (h.receipt.verdict !== "SKIPPED" && scopeHasOneWayDoorTrigger(h.receipt, h.bytes ?? undefined)) {
      return { door: "one-way", source: `${SCOPE_GATE} history (${ONE_WAY_DOOR_TRIGGER})` };
    }
  }
  const resolved =
    input.effectiveUClass ?? {
      cls: effectiveClass(input.classed, {
        issue: input.issue,
        receiptAt: input.receiptAt,
        proseCutoverAt: input.proseCutoverAt,
        requireMandate: input.requireMandate,
      }).cls,
      stale: false,
    };
  const cls = resolved.cls;
  if (cls === undefined) return { door: "one-way", source: resolved.stale ? "user-impact stale-head" : "unclassified" };
  const d = doorRung({ ladder: null, policy: input.policy, posture: input.posture, u: cls, crossings: input.crossings, bleedReducing: false });
  const rung = `rung ${d.rung} (${d.door})`;
  if (d.rung === "R0") return { door: "one-way", source: rung };
  if (scope !== undefined) {
    if (scope.status !== "pass") return { door: "one-way", source: `${SCOPE_GATE} ${scope.status}` };
    if (scope.bytes === null) return { door: "one-way", source: `${SCOPE_GATE} unverified` };
  }
  for (const h of scopeHistory) {
    if (h.receipt.verdict !== "SKIPPED" && h.bytes === null) {
      return { door: "one-way", source: `${SCOPE_GATE} history unverified` };
    }
  }
  return { door: "two-way", source: df === undefined ? rung : `${DEFINE_FUTURE}, ${rung}` };
}

/** Whether any inline evidence item (`GATE_INLINE_KINDS`) on `r` fails its recorded sha256 digest. */
function hasBadInlineDigest(r: GateReceipt): boolean {
  const inline: ReadonlyArray<string> = GATE_INLINE_KINDS;
  return r.evidence.some((e) => inline.includes(e.kind) && "content" in e && typeof e.content === "string" && sha256Hex(e.content) !== e.sha256);
}

/** Whether an `understand-scope` receipt carries a held `one-way-door` trigger in its inline evidence or verified artifact bytes. */
function scopeHasOneWayDoorTrigger(r: GateReceipt, bytes?: Uint8Array | undefined): boolean {
  const inline: ReadonlyArray<string> = GATE_INLINE_KINDS;
  const texts = r.evidence.flatMap((e) => (inline.includes(e.kind) && "content" in e && typeof e.content === "string" ? [e.content] : []));
  return parseTriggerLines(evidenceLines(texts, bytes)).includes(ONE_WAY_DOOR_TRIGGER);
}

/** A receipt's inline evidence lines (text, log, test-run, e2e), trimmed. */
function doorLines(r: GateReceipt): string[] {
  const inline: ReadonlyArray<string> = GATE_INLINE_KINDS;
  return r.evidence.flatMap((e) => (inline.includes(e.kind) && "content" in e && typeof e.content === "string" ? e.content.split(/\r\n|\r|\n/).map((l) => l.trim()) : []));
}

/**
 * A define-future door line that names a one-way door: labelled `one-way`, or any of whose counts,
 * wherever they sit on the line (`(+1 -1 ~0)`, `(+1 −1 ~0)`, `(edges +3 -1 ~0, nodes +0 -0 ~0)`),
 * shows a removal or a change, whatever its label (`-`, `−` (U+2212), or `~` above 0).
 */
export function oneWayDoorLine(line: string): boolean {
  const m = /^door:\s*(one-way|two-way)\b(.*)$/i.exec(line);
  if (m === null) return false;
  if (m[1]!.toLowerCase() === "one-way") return true;
  return [...m[2]!.matchAll(/(?:^|[\s(,])[-\u2212~](\d+)\b/g)].some((c) => Number(c[1]) > 0);
}

/** The `eris loop launch` command a missing review on a one-way merge dispatches; `cwd` is shell-quoted. */
export function reviewDispatch(issue: string, cwd: string): string {
  const r = REVIEW_DISPATCH;
  return `eris loop launch ${r.loop} ${issue} --cwd ${shellQuote(cwd)} --runtime ${r.runtime} --pool ${r.pool} --unclaimed`;
}

/** The main clone a checkout belongs to: the git common dir's parent when it is a `.git`, else the checkout itself. */
async function mainClone(g: Git, top: string): Promise<string> {
  const r = await run(g, top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const common = ok(r) ? r.stdout.toString("utf8").trim() : "";
  return posix.basename(common) === ".git" ? posix.dirname(common) : top;
}

/** The one action `gate ci` judges. */
export type CiAction = "merge";

export interface UnlockInput {
  readonly ep: GatesEndpoint;
  readonly issue: string;
  readonly action: UnlockAction;
  /** The PR's base ref or sha: the bar's registry is read at the merge-base of it and HEAD. */
  readonly base: string;
  /** Expected `<owner>/<repo>` slug (e.g. from GitHub `pull_request.base.repo.full_name`); must agree with `origin` when both exist. */
  readonly repo?: string | undefined;
  /** The PR head the receipts must be bound to: omitted defaults to the checkout's HEAD. */
  readonly headSha?: string | undefined;
  /** The PR's head branch name (e.g. GitHub `pull_request.head.ref`); used to reject earlier slices' receipts on stacked branches and match `gates.yaml` `when.branches`. */
  readonly headBranch?: string | undefined;
  /** The PR's labels (e.g. GitHub `pull_request.labels[].name`); used to match `gates.yaml` `when.labels` (omitted fails closed). */
  readonly labels?: readonly string[] | undefined;
  /** The pull request number: verifies HEAD matches the PR head via `gh` (unless `prHeadVerified` is set by a trusted CI event alongside `headSha`), binds `linear-review` receipts to this PR (required when an external PR-scoped review gate sits in the bar), and names it in dispatch rows (`<N>` when absent). */
  readonly pr?: number | undefined;
  /** True only when a trusted caller (e.g. `eris gate ci` reading GitHub's `pull_request` event) already coupled `pr` and `headSha`; `verifiedHeadSha` still verifies `headSha` against the checkout. */
  readonly prHeadVerified?: boolean | undefined;
  /** The registry path, relative to the repo root. */
  readonly registry: string;
  /** True when `--registry` was passed explicitly; refuses instead of reading a missing path as "no registry". */
  readonly registryExplicit?: boolean | undefined;
  /** For `deploy`: the `owner/repo` that owns the deployed system (hard rule: must match origin). */
  readonly target?: string | undefined;
  /** For `effect`: the effect kind (hard rule: never contains a data-destroying segment). */
  readonly effectKind?: string | undefined;
  /** Receipt comment ids that must be present in the issue's listing before judging (`--expect`). */
  readonly expect?: ReadonlyArray<string> | undefined;
  readonly expectDelaysMs?: ReadonlyArray<number> | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly cwd: string;
  readonly g: Git;
  /** The posture's source: its name and its read. */
  readonly doctrine: { readonly file: string; readonly read: DoctrineRead | null };
  /** Distribution review-report judging (`gatePlugin({ reviews })`); absent fails closed as `blocking`. */
  readonly reviews?: GateReviews | undefined;
  /** The build's door reader (`GateDefaults.changeImpact`), read on a merge when the registry links doors. */
  readonly changeImpact?: ((req: ChangeImpactRequest) => Promise<ChangeImpact | null>) | undefined;
  readonly now: Date;
  /** The 429 policy of the receipt reads. */
  readonly readRetry: RetryOpts;
  /** Set (`--announce`): an `unlocked` decision records its `unlocked-<action>` receipts. */
  readonly announce?:
    | {
        readonly actor: string;
        readonly actorInfo?: GateActor | undefined;
        readonly writeRetry: RetryOpts;
        readonly receiptLink?: ReceiptLink | null | undefined;
        /** The build's asks client (`GateDefaults.raiseAsk`). */
        readonly raiseAsk?: GateDefaults["raiseAsk"];
      }
    | undefined;
  readonly out: (line: string) => void;
  readonly warn: (line: string) => void;
}

export type Decision = "unlocked" | "human-signed" | "not-needed";

/** Split `<gate>` or `<gate>:<qualifier>` at the first `:`, keeping any compound qualifier tail intact. */
function splitGate(gate: string): readonly [string, string | undefined] {
  const i = gate.indexOf(":");
  return i === -1 ? [gate, undefined] : [gate.slice(0, i), gate.slice(i + 1)];
}

const effortIndex = (qualifier: string | undefined): number =>
  qualifier === undefined ? -1 : (GATE_REVIEW_EFFORTS as readonly string[]).indexOf(qualifier);

/** Whether `own` already covers `candidate` (never shadowing stricter effort, `:clean`, or unknown/compound qualifiers). */
function reviewGateCovered(own: ReadonlyArray<string>, candidate: string): boolean {
  if (own.includes(candidate)) return true;
  const [base, qual] = splitGate(candidate);
  if (qual === undefined) return own.some((g) => splitGate(g)[0] === base);
  const need = EXTERNAL_REVIEW_GATES.has(base) ? -1 : effortIndex(qual);
  if (need < 0) return false;
  return own.some((g) => {
    const [oBase, oQual] = splitGate(g);
    return oBase === base && effortIndex(oQual) >= need;
  });
}

/**
 * The bar's gates for one surface and action, and whether the surface does not list the action at all.
 * `review` is what the posture's review funnel asks for; stricter or unknown qualifiers are unioned rather than shadowed.
 */
export function unlockBar(
  surface: Pick<MatchedSurface, "name" | "one_way_unlock">,
  action: UnlockAction,
  raise: Readonly<Record<string, Partial<Record<UnlockAction, ReadonlyArray<string>>>>> | undefined,
  review: ReadonlyArray<string> = [],
): { readonly gates: readonly string[]; readonly unlisted: boolean } {
  const repo = surface.one_way_unlock?.[action];
  const ownRaise = raise !== undefined && Object.hasOwn(raise, surface.name) ? raise[surface.name]?.[action] : undefined;
  const allRaise = raise !== undefined && Object.hasOwn(raise, RAISE_ALL) ? raise[RAISE_ALL]?.[action] : undefined;
  const raised = [...(ownRaise ?? []), ...(allRaise ?? [])];
  const own = [...(repo ?? []), ...raised];
  return { gates: [...new Set([...own, ...review.filter((g) => !reviewGateCovered(own, g)), ...ALWAYS_UNLOCK_GATES])], unlisted: repo === undefined };
}

/** Maximum allowed clock skew (5 min) when `audit.at` sits ahead of `now`; further future timestamps fail closed to `stale`. */
const MAX_CLOCK_SKEW_MS = 300_000;

/** Printable ASCII only (`0x20..0x7E`): refuses control chars, invisible Unicode, Variation Selectors, combining marks, non-ASCII whitespace, and homoglyphs so tokens can never be hidden, split, or fused. */
export const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

/** The hard rule that keeps this action with a human whatever the evidence, or null. */
export function hardRule(action: UnlockAction, facts: { readonly target?: string | undefined; readonly effectKind?: string | undefined; readonly origin: string | null }): string | null {
  if (action === "deploy") {
    const rawTarget = facts.target;
    const target = rawTarget?.trim();
    if (rawTarget === undefined || target === undefined || isBlankGrant(rawTarget)) {
      return `deploy to (no --target): a system another owner holds stays with that owner (this checkout is ${facts.origin ?? "not a hosted origin"})`;
    }
    if (!PRINTABLE_ASCII.test(rawTarget)) {
      return `deploy to (invalid --target): only printable ASCII characters are allowed (this checkout is ${facts.origin ?? "not a hosted origin"})`;
    }
    if (facts.origin === null || target.toLowerCase() !== facts.origin.toLowerCase()) {
      return `deploy to ${target}: a system another owner holds stays with that owner (this checkout is ${facts.origin ?? "not a hosted origin"})`;
    }
  }
  if (action === "effect") {
    const rawEffect = facts.effectKind;
    const raw = rawEffect?.trim();
    if (rawEffect === undefined || raw === undefined || isBlankGrant(rawEffect)) {
      return "effect (no --effect-kind): a data-destroying effect never unlocks";
    }
    if (!PRINTABLE_ASCII.test(rawEffect)) {
      return "effect (invalid --effect-kind): only printable ASCII characters are allowed";
    }
    const tokens = raw
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const hit = tokens.find((seg) => (DATA_DESTROYING as readonly string[]).includes(seg));
    if (tokens.length === 0 || hit !== undefined) {
      return `effect ${tokens.length > 0 ? raw : "(no --effect-kind)"}: a data-destroying effect never unlocks`;
    }
  }
  return null;
}

/** `30d` / `720h` in milliseconds, or `NaN` when `ttl` does not match `AUDIT_TTL` or exceeds safe integer precision. */
export function ttlMs(ttl: string): number {
  if (!AUDIT_TTL.test(ttl)) return NaN;
  const n = Number(ttl.slice(0, -1));
  const ms = n * (ttl.endsWith("h") ? 3_600_000 : 86_400_000);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : NaN;
}

/** Whether `ageMs` exceeds `ttl`, sits past allowed clock skew in the future, or either value is non-finite / malformed (fail-closed to stale). */
function isAuditStale(ageMs: number, ttl: string): boolean {
  const limit = ttlMs(ttl);
  return !Number.isFinite(ageMs) || ageMs < -MAX_CLOCK_SKEW_MS || !Number.isFinite(limit) || limit <= 0 || ageMs > limit;
}

function unresolved(what: string, fix = "Check out the PR with fetch-depth: 0 so its base and head commits are present."): never {
  return precondition("gate-unlock-unresolved", what, fix);
}

function policyInvalid(file: string, why: string): never {
  return precondition(
    "gate-policy-invalid",
    `${file}: ${why}`,
    "Make gates.yaml a valid gates-policy@2 file (schema: gates-policy@2, rules: [...]) with no symlinks, duplicate keys, anchors, or raw tokens.",
  );
}

function isMissingFsError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * The repo's `gates.yaml` committed at `rev`, decoded strictly as `gates-policy@2`; null only when `rev` has no such entry.
 * Symlinks, gitlinks, non-regular entries, oversized files, and invalid policies fail closed (`gate-policy-invalid`); git failures stop (`gate-unlock-unresolved`).
 */
export async function gatesPolicyAt(g: Git, top: string, rev: string, label: string): Promise<GatesPolicyFile | null> {
  const ls = await run(g, top, ["ls-tree", "-z", rev, "--", GATES_POLICY_FILE]);
  if (!ok(ls)) return unresolved(`git could not list ${GATES_POLICY_FILE} at ${label}`, "Re-run; check 'git ls-tree' works in this checkout.");
  const entry = ls.stdout.toString("utf8").split("\0")[0] ?? "";
  if (entry === "") return null;
  const tab = entry.indexOf("\t");
  const header = tab === -1 ? entry : entry.slice(0, tab);
  if (header.startsWith("120000 ")) return policyInvalid(`${GATES_POLICY_FILE} (${label})`, "a symlink; gates.yaml must be a regular file");
  if (header.startsWith("160000 ")) return policyInvalid(`${GATES_POLICY_FILE} (${label})`, "a gitlink/submodule; gates.yaml must be a regular file");
  if (!/^(?:100644|100755) blob [0-9a-f]{40,}$/.test(header)) {
    return policyInvalid(`${GATES_POLICY_FILE} (${label})`, "not a regular file");
  }
  const sz = await run(g, top, ["cat-file", "-s", `${rev}:${GATES_POLICY_FILE}`]);
  if (!ok(sz)) return unresolved(`git could not stat ${GATES_POLICY_FILE} at ${label}`, "Re-run; check 'git cat-file' works in this checkout.");
  const bytes = Number(sz.stdout.toString("utf8").trim());
  if (Number.isFinite(bytes) && bytes > GATES_POLICY_MAX_BYTES) {
    return policyInvalid(`${GATES_POLICY_FILE} (${label})`, `exceeds ${GATES_POLICY_MAX_BYTES}-byte maximum`);
  }
  const shown = await run(g, top, ["show", `${rev}:${GATES_POLICY_FILE}`]);
  if (!ok(shown)) return unresolved(`git could not read ${GATES_POLICY_FILE} at ${label}`, "Re-run; check 'git show' works in this checkout.");
  const v = validateGatesPolicyYaml(shown.stdout.toString("utf8"));
  return v.ok ? v.value : policyInvalid(`${GATES_POLICY_FILE} (${label})`, gatesPolicyIssuesText(v.issues));
}

/**
 * Refuse (`gate-policy-invalid`) when any `gates.yaml` `surfaces.*.class_taxonomy` path or any of its
 * ancestor directories is a symlink or gitlink in `rev`.
 */
export async function assertRegularGatesPolicyTree(
  g: Git,
  top: string,
  rev: string,
  label: string,
  policy: GatesPolicyFile | null,
): Promise<void> {
  if (policy === null) return;
  const exact = new Set<string>();
  for (const spec of Object.values(policy.surfaces)) {
    const n = posix.normalize(spec.class_taxonomy);
    if (n === "." || n === "") continue;
    const parts = n.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i++) exact.add(parts.slice(0, i).join("/"));
    exact.add(n);
  }
  if (exact.size === 0) return;
  const ls = await run(g, top, ["ls-tree", "-z", rev, "--", ...[...exact].sort()]);
  if (!ok(ls)) return unresolved(`git ls-tree ${rev} failed`, "Re-run; check 'git ls-tree' works in this checkout.");
  for (const rec of ls.stdout.toString("utf8").split("\0")) {
    if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
    const tab = rec.indexOf("\t");
    const path = tab === -1 ? rec : rec.slice(tab + 1);
    policyInvalid(
      `${path} (${label})`,
      rec.startsWith("160000 ") ? "a gitlink/submodule; gates.yaml class_taxonomy and parent directories must be regular files/directories" : "a symlink; gates.yaml class_taxonomy and parent directories must not be symlinks",
    );
  }
}

/** Current checkout branch name (`git symbolic-ref --short HEAD`), or `null` when detached/unavailable. */
async function currentBranch(g: Git, top: string): Promise<string | null> {
  const sym = await run(g, top, ["symbolic-ref", "--short", "HEAD"]);
  if (!ok(sym)) return null;
  const name = sym.stdout.toString("utf8").trim();
  return name !== "" ? name : null;
}

/**
 * The repo's working-tree `gates.yaml`, decoded strictly as `gates-policy@2`; null only when absent on disk.
 * Symlinks, directories, oversized files, unreadable files, and invalid policies fail closed (`gate-policy-invalid`).
 */
function worktreeGatesPolicy(top: string): GatesPolicyFile | null {
  const abs = join(top, GATES_POLICY_FILE);
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(abs);
  } catch (e) {
    if (isMissingFsError(e)) return null;
    return policyInvalid(`${GATES_POLICY_FILE} (working tree)`, `cannot stat: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (st.isSymbolicLink()) return policyInvalid(`${GATES_POLICY_FILE} (working tree)`, "a symlink; gates.yaml must be a regular file");
  if (!st.isFile()) return policyInvalid(`${GATES_POLICY_FILE} (working tree)`, "not a regular file");
  if (st.size > GATES_POLICY_MAX_BYTES) return policyInvalid(`${GATES_POLICY_FILE} (working tree)`, `exceeds ${GATES_POLICY_MAX_BYTES}-byte maximum`);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch (e) {
    if (isMissingFsError(e)) return null;
    return policyInvalid(`${GATES_POLICY_FILE} (working tree)`, `cannot read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const v = validateGatesPolicyYaml(text);
  return v.ok ? v.value : policyInvalid(`${GATES_POLICY_FILE} (working tree)`, gatesPolicyIssuesText(v.issues));
}

const shownPolicyPath = (p: string): string => p.replace(/[\x00-\x1f\x7f]+/g, " ");

function policyRuleLabel(m: MatchedGatesPolicyRule): string {
  if (m.matched_files.length > 0) {
    const shown = m.matched_files.slice(0, 5).map(shownPolicyPath).join(", ");
    return m.matched_files.length > 5 ? `${shown}, and ${m.matched_files.length - 5} more` : shown;
  }
  if (m.matched_surfaces.length > 0) return `surface ${m.matched_surfaces.join(", ")}`;
  return "always";
}

/** A linked door the change reaches, and the surface that links it. */
export interface Reached {
  readonly surface: string;
  readonly door: string;
  readonly via: string;
  /** The changed files behind the door, and those known not to be (`ChangeDoor.through`, `ChangeDoor.clear`); absent when the build does not list them. */
  readonly through?: readonly string[] | undefined;
  readonly clear?: readonly string[] | undefined;
}

/**
 * What the change does to the doors `linked` names: the ones it reaches, the ones whose declaration it removes
 * or alters, and the ones it adds. A link with no reader, naming a door neither side declares, or reported twice, refuses.
 */
export async function readLinkedDoors(
  linked: ReadonlyMap<string, string>,
  read: UnlockInput["changeImpact"],
  req: ChangeImpactRequest,
  registry: string,
): Promise<{ readonly reached: Reached[]; readonly changed: string[]; readonly added: string[] }> {
  if (linked.size === 0) return { reached: [], changed: [], added: [] };
  if (read === undefined) {
    return unresolved(
      `${registry} at the merge-base links external doors, and this build reads no door facts`,
      "Run the build that reads the estate's doors (its gate plugin is given changeImpact), or remove the surfaces' entrypoints.",
    );
  }
  const impact = await read(req);
  const doors = new Map((impact?.doors ?? []).map((d) => [d.id, d]));
  const dangling = [...linked.keys()].filter((id) => !doors.has(id)).sort();
  if (dangling.length > 0) {
    return unresolved(
      `${registry} at the merge-base links door(s) neither side of the change declares: ${dangling.join(", ")}`,
      "Link only doors the estate declares ('eris lint surfaces' names a dangling link), then re-run.",
    );
  }
  const ids = (impact?.doors ?? []).map((d) => d.id).filter((id) => linked.has(id));
  const twice = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].sort();
  if (twice.length > 0) return unresolved(`this build reports door(s) more than once: ${twice.join(", ")}`, "Fix the build's door reader: one row per door.");
  const reached: Reached[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  for (const [id, surface] of [...linked].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const d = doors.get(id)!;
    if (d.reaches !== undefined) reached.push({ surface, door: id, via: d.reaches.replace(/\s+/g, " ").trim(), through: d.through?.map((p) => posix.normalize(p)), clear: d.clear?.map((p) => posix.normalize(p)) });
    if (d.change === "removed" || d.change === "changed") changed.push(id);
    if (d.change === "added") added.push(id);
  }
  return { reached, changed, added };
}

const GH_TIMEOUT_MS = 60_000;
const SHA_40 = /^[0-9a-f]{40}$/i;

/**
 * Resolve pull request `pr`'s head commit sha and the branch it targets via `gh` against the checkout's `origin` remote.
 * Fails closed (`gate-unlock-unresolved`) when `pr` is invalid, origin is not hosted, `gh` fails,
 * or the reply names no 40-hex `headRefOid`.
 */
async function resolvePrHead(g: Git, top: string, pr: number): Promise<{ readonly oid: string; readonly target: string }> {
  if (!Number.isSafeInteger(pr) || pr <= 0) return unresolved(`--pr ${pr}: not a positive pull request number`, "Pass --pr <N> with a valid pull request number.");
  const slug = await originSlug(g, top);
  if (slug === null) {
    return unresolved(
      `--pr ${pr}: this checkout has no hosted origin to resolve pull request #${pr}`,
      "Run from a checkout whose origin points to GitHub, or omit --pr and pass --head-sha <sha> from the PR head checkout.",
    );
  }
  const host = await originHost(g, top);
  const r = await g.run(["gh", "pr", "view", String(pr), "-R", host === undefined ? slug : `${host}/${slug}`, "--json", "headRefOid,baseRefName"], { timeoutMs: GH_TIMEOUT_MS });
  if (!ok(r)) {
    const detail = r.kind === "exit" ? `exit ${r.code}: ${r.stderr.toString("utf8").trim().slice(0, 300)}` : r.kind;
    return unresolved(
      `--pr ${pr}: gh could not read pull request #${pr} on ${slug} (${detail})`,
      `Check 'gh auth status' and that pull request #${pr} exists on ${slug}, then re-run.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout.toString("utf8"));
  } catch {
    parsed = null;
  }
  const oid =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && typeof (parsed as { headRefOid?: unknown }).headRefOid === "string"
      ? (parsed as { headRefOid: string }).headRefOid.toLowerCase()
      : "";
  if (!SHA_40.test(oid)) {
    return unresolved(
      `--pr ${pr}: gh returned no 40-hex headRefOid for pull request #${pr} on ${slug}`,
      `Check that pull request #${pr} exists on ${slug}, then re-run.`,
    );
  }
  const target = (parsed as { baseRefName?: unknown }).baseRefName;
  if (typeof target !== "string" || target === "") return unresolved(`--pr ${pr}: gh returned no baseRefName for pull request #${pr} on ${slug}`, "Update gh, then re-run.");
  return { oid, target };
}

/**
 * The event's head sha, resolved, when it is the checkout's HEAD or the PR parent of the merge commit
 * CI checks out: `HEAD^2` of a two-parent merge whose first parent is the base tip and whose tree is
 * git's clean merge of the two. Any other sha refuses, so the bar is never judged at a head that is not
 * the one checked out.
 */
export async function verifiedHeadSha(g: Git, top: string, headSha: string, checkout: string, tip: string, pr?: number): Promise<string> {
  if (!SHA_40.test(headSha)) return unresolved(`head ${headSha}: not a full 40-hex commit sha`);
  const named = await revParse(g, headSha.toLowerCase(), top);
  if (named !== null && named === checkout) return named;
  const [first, second, third] = await Promise.all([revParse(g, "HEAD^1", top), revParse(g, "HEAD^2", top), revParse(g, "HEAD^3", top)]);
  if (named !== null && named === second && first === tip && third === null && (await isCleanMerge(g, top, "HEAD", tip, named))) return named;
  const label = pr !== undefined ? `PR #${pr} head ${headSha.slice(0, 12)}` : `head ${headSha.slice(0, 12)}`;
  const fix =
    pr !== undefined
      ? `Run from the PR #${pr} worktree or check out the PR head (gh pr checkout ${pr}), then re-run.`
      : "Check out the PR head (or the merge commit CI builds for it) with fetch-depth: 0.";
  return unresolved(
    `${label} is not the checkout HEAD ${checkout.slice(0, 12)} or the PR parent of a merge commit onto the base${named === null ? " (not a commit in this checkout)" : ""}`,
    fix,
  );
}

/** Whether a receipt's artifact is bound to `head`: recorded at it, or at an ancestor with only gate notes and no merge since. */
function boundToHead(g: Git, top: string, artifact: GateArtifact, head: string): Promise<CommitBound> {
  if (artifact._tag !== "git" || artifact.commit === undefined) return Promise.resolve({ bound: false, why: "the receipt names no commit (a file artifact)" });
  return commitBoundToHead(g, top, artifact.commit, head);
}

/** The `eris gate check --unlock <action> ... --announce` command carrying the original check's required and non-default arguments. */
export function announceCommand(
  input: Pick<UnlockInput, "issue" | "action" | "base" | "repo" | "headSha" | "pr" | "registry" | "registryExplicit" | "target" | "effectKind">,
): string {
  const parts = ["eris gate check", `--issue ${shellQuote(input.issue)}`, `--unlock ${input.action}`];
  if (input.action === "deploy") {
    const t = input.target?.trim();
    parts.push(`--target ${t !== undefined && t !== "" && PRINTABLE_ASCII.test(input.target!) ? shellQuote(t) : "<owner/repo>"}`);
  }
  if (input.action === "effect") {
    const k = input.effectKind?.trim();
    parts.push(`--effect-kind ${k !== undefined && k !== "" && PRINTABLE_ASCII.test(input.effectKind!) ? shellQuote(k) : "<kind>"}`);
  }
  if (input.base !== "origin/main") parts.push(`--base ${shellQuote(input.base)}`);
  if (input.pr !== undefined) parts.push(`--pr ${input.pr}`);
  if (input.repo !== undefined) parts.push(`--repo ${shellQuote(input.repo)}`);
  if (input.headSha !== undefined) parts.push(`--head-sha ${shellQuote(input.headSha)}`);
  if (input.registryExplicit === true) parts.push(`--registry ${shellQuote(input.registry)}`);
  parts.push("--announce");
  return parts.join(" ");
}

/**
 * Whether a passing `define-future` receipt is bound to this PR.
 *
 * `define-future` is a planning-stage, strictly door-closing signal: its provenance comes either
 * from a committed `git` artifact (`repo` + full 40-hex `commit`) or from a verified `file`
 * artifact's `recorded-at:` evidence line (`repo` + full 40-hex `head`, attached by `gate record`
 * for file-backed `define-future` notes such as `<git-dir>/eris/...`). In both cases `expectedRepo`
 * and the recorded repo must be valid `<owner>/<repo>` slugs that match, the commit must lie
 * strictly in `fork..head` (equal to or an ancestor of `head`, and not an ancestor of the
 * merge-base `fork`), and when recorded on an earlier commit naming a branch, that branch must
 * match the checked branch (rejecting squash-merged parent slices on stacked branches). Unbound
 * file receipts, missing/malformed repos, base/older-slice commits, off-branch commits, wrong
 * repos, and git errors all fail closed (AU1, AU3).
 */
export async function defineFutureBoundToPr(
  g: Git,
  top: string,
  receipt: Pick<GateReceipt, "artifact" | "evidence">,
  head: string,
  fork: string,
  expectedRepo: string,
  headBranch?: string,
): Promise<CommitBound> {
  let repo: string;
  let commit: string;
  let branches: ReadonlyArray<string>;
  if (receipt.artifact._tag === "file") {
    const at = recordedAtOf(receipt);
    if (at === null) {
      return { bound: false, why: "the file artifact carries no recorded-at PR provenance" };
    }
    repo = at.repo;
    commit = at.commit;
    branches = at.branches;
  } else {
    if (receipt.artifact.commit === undefined) return { bound: false, why: "the receipt names no commit" };
    repo = receipt.artifact.repo;
    commit = receipt.artifact.commit;
    branches = SHA_40.test(receipt.artifact.ref) ? [] : [receipt.artifact.ref];
  }
  if (!SHA_40.test(commit)) return { bound: false, why: `recorded commit '${commit.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!SHA_40.test(head)) return { bound: false, why: `head '${head.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!SHA_40.test(fork)) return { bound: false, why: `merge-base '${fork.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!isValidTargetRepo(expectedRepo)) {
    const label = expectedRepo.replace(/\s+/g, " ").trim();
    return { bound: false, why: `expected repo ${label || "(none)"} is not a valid <owner>/<repo> slug` };
  }
  if (!isValidTargetRepo(repo)) {
    const label = repo.replace(/\s+/g, " ").trim();
    return { bound: false, why: `recorded repo ${label || "(blank)"} is not a valid <owner>/<repo> slug` };
  }
  if (repo.toLowerCase() !== expectedRepo.toLowerCase()) {
    return { bound: false, why: `recorded on repo ${repo}, not ${expectedRepo}` };
  }
  const lc = commit.toLowerCase();
  const lh = head.toLowerCase();
  const lf = fork.toLowerCase();
  if (lc === lf) {
    return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is already on the base ${lf.slice(0, 12)} (not a PR commit)` };
  }
  if (lc !== lh) {
    const inHead = await run(g, top, ["merge-base", "--is-ancestor", lc, lh]);
    if (inHead.kind === "exit" && inHead.code === 1) {
      return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is not an ancestor of the head ${lh.slice(0, 12)}` };
    }
    if (!ok(inHead)) {
      return { bound: false, why: `git could not check whether ${lc.slice(0, 12)} is an ancestor of the head ${lh.slice(0, 12)}` };
    }
  }
  const inFork = await run(g, top, ["merge-base", "--is-ancestor", lc, lf]);
  if (ok(inFork)) {
    return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is already on the base ${lf.slice(0, 12)} (not a PR commit)` };
  }
  if (!(inFork.kind === "exit" && inFork.code === 1)) {
    return { bound: false, why: `git could not check whether ${lc.slice(0, 12)} is already on the base ${lf.slice(0, 12)}` };
  }
  if (lc !== lh && branches.length > 0) {
    const onBranch = await isCheckedBranch(g, top, lh, headBranch, branches);
    if (onBranch === "no") {
      return { bound: false, why: `recorded on ${branches.join(", pushed as ")}, which is not the branch checked here` };
    }
  }
  return { bound: true };
}

/**
 * Whether a passing `understand-scope` receipt is bound to this PR (`fork..head` and branch):
 * a `git` artifact with a full 40-hex commit matching `expectedRepo`, or a `file` artifact carrying
 * `recorded-at:` provenance matching `expectedRepo`, whose recorded commit lies strictly in
 * `fork..head` (equal to or an ancestor of `head`, and not an ancestor of the merge-base `fork`).
 * When recorded on an earlier commit (`commit !== head`), it must carry branch provenance matching
 * the checked branch (`isCheckedBranch === "yes"`): empty branches (detached earlier recording) and
 * `"unknown"` (detached checkout without `headBranch`) fail closed. Unbound file receipts,
 * missing/malformed repos, wrong repos, base/older-slice commits, off-branch commits, and git
 * errors all fail closed (AU1, AU3).
 */
export async function understandScopeBound(
  g: Git,
  top: string,
  receipt: Pick<GateReceipt, "artifact" | "evidence">,
  head: string,
  fork: string,
  expectedRepo: string,
  headBranch?: string,
): Promise<CommitBound> {
  let repo: string;
  let commit: string;
  let branches: ReadonlyArray<string>;
  if (receipt.artifact._tag === "file") {
    const at = recordedAtOf(receipt);
    if (at === null) {
      return { bound: false, why: "the file artifact carries no recorded-at PR provenance" };
    }
    repo = at.repo;
    commit = at.commit;
    branches = at.branches;
  } else {
    if (receipt.artifact.commit === undefined) return { bound: false, why: "the receipt names no commit" };
    repo = receipt.artifact.repo;
    commit = receipt.artifact.commit;
    branches = SHA_40.test(receipt.artifact.ref) ? [] : [receipt.artifact.ref];
  }
  if (!SHA_40.test(commit)) return { bound: false, why: `recorded commit '${commit.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!SHA_40.test(head)) return { bound: false, why: `head '${head.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!SHA_40.test(fork)) return { bound: false, why: `merge-base '${fork.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!isValidTargetRepo(expectedRepo)) {
    const label = expectedRepo.replace(/\s+/g, " ").trim();
    return { bound: false, why: `expected repo ${label || "(none)"} is not a valid <owner>/<repo> slug` };
  }
  if (!isValidTargetRepo(repo)) {
    const label = repo.replace(/\s+/g, " ").trim();
    return { bound: false, why: `recorded repo ${label || "(blank)"} is not a valid <owner>/<repo> slug` };
  }
  if (repo.toLowerCase() !== expectedRepo.toLowerCase()) {
    return { bound: false, why: `recorded on repo ${repo}, not ${expectedRepo}` };
  }
  const lc = commit.toLowerCase();
  const lh = head.toLowerCase();
  const lf = fork.toLowerCase();
  if (lc === lf) {
    return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is already on the base ${lf.slice(0, 12)} (not a PR commit)` };
  }
  if (lc !== lh) {
    const inHead = await run(g, top, ["merge-base", "--is-ancestor", lc, lh]);
    if (inHead.kind === "exit" && inHead.code === 1) {
      return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is not an ancestor of the head ${lh.slice(0, 12)}` };
    }
    if (!ok(inHead)) {
      return { bound: false, why: `git could not check whether ${lc.slice(0, 12)} is an ancestor of the head ${lh.slice(0, 12)}` };
    }
  }
  const inFork = await run(g, top, ["merge-base", "--is-ancestor", lc, lf]);
  if (ok(inFork)) {
    return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is already on the base ${lf.slice(0, 12)} (not a PR commit)` };
  }
  if (!(inFork.kind === "exit" && inFork.code === 1)) {
    return { bound: false, why: `git could not check whether ${lc.slice(0, 12)} is already on the base ${lf.slice(0, 12)}` };
  }
  if (lc !== lh) {
    if (branches.length === 0) {
      return { bound: false, why: `recorded at earlier commit ${lc.slice(0, 12)} with no branch provenance (detached HEAD cannot prove this PR branch)` };
    }
    const onBranch = await isCheckedBranch(g, top, lh, headBranch, branches);
    if (onBranch === "no") {
      return { bound: false, why: `recorded on ${branches.join(", pushed as ")}, which is not the branch checked here` };
    }
    if (onBranch !== "yes") {
      return { bound: false, why: `recorded on ${branches.join(", pushed as ")}, and git could not verify the branch checked here` };
    }
  }
  return { bound: true };
}

/** Whether an external review gate's receipt is bound to `head` and to `--pr <N>`. */
function externalBoundToHead(g: Git, top: string, gate: string, receipt: GateReceipt, head: string, pr?: number): Promise<CommitBound> {
  const lr = linearReviewHead(receipt);
  if (lr === null) return Promise.resolve({ bound: false, why: "the receipt carries no single 'pr: <N> @ <sha>' evidence line" });
  if (pr === undefined || !Number.isSafeInteger(pr) || pr <= 0) {
    return Promise.resolve({ bound: false, why: `PR-scoped ${gate} requires --pr <N> to verify PR-number binding (receipt names PR #${lr.pr})` });
  }
  if (lr.pr !== pr) {
    return Promise.resolve({ bound: false, why: `the receipt was recorded for PR #${lr.pr}, not PR #${pr}` });
  }
  return commitBoundToHead(g, top, lr.headSha, head);
}

/** Whether `receipt` carries a text evidence line exactly `line`. */
export const carriesLine = (receipt: GateReceipt, line: string): boolean =>
  receipt.evidence.some((e) => e.kind === "text" && "content" in e && typeof e.content === "string" && e.content.split(/\r\n|\r|\n/).includes(line));

/** The latest receipt per gate on `issue`'s listing, by the store's UTC epoch ns (ties go to the later row); fails closed on undecodable rows or unparseable timestamps. */
function latestByGate(issue: string, receipts: ReadonlyArray<ListedReceipt>): Map<string, Latest> {
  const latest = new Map<string, Latest>();
  const latestNs = new Map<string, bigint>();
  for (const c of receipts) {
    const d = unwrap(decodeListedReceipt(c, issue));
    if (d.receipt.issue !== issue) continue;
    const prevNs = latestNs.get(d.receipt.gate);
    if (prevNs === undefined || d.atNs >= prevNs) {
      latest.set(d.receipt.gate, { receipt: d.receipt, version: d.version, at: d.at, id: d.id });
      latestNs.set(d.receipt.gate, d.atNs);
    }
  }
  return latest;
}

/** `issue`'s receipts for `gate`, in listing order; fails closed on undecodable rows or unparseable timestamps. */
function gateReceiptsOf(issue: string, gate: string, receipts: ReadonlyArray<ListedReceipt>): GateReceipt[] {
  return receipts.flatMap((c) => {
    const d = unwrap(decodeListedReceipt(c, issue));
    return d.receipt.issue === issue && d.receipt.gate === gate ? [d.receipt] : [];
  });
}

/** `issue`'s receipts for `gate`, newest first in the order `latestByGate` picks its latest; fails closed on undecodable rows or unparseable timestamps. */
function gateHistory(issue: string, gate: string, receipts: ReadonlyArray<ListedReceipt>): Latest[] {
  return receipts
    .map((c, idx) => ({ idx, d: unwrap(decodeListedReceipt(c, issue)) }))
    .filter(({ d }) => d.receipt.issue === issue && d.receipt.gate === gate)
    .sort((a, b) => (a.d.atNs > b.d.atNs ? -1 : a.d.atNs < b.d.atNs ? 1 : b.idx - a.idx))
    .map(({ d, idx }) => ({ receipt: d.receipt, version: d.version, at: d.at, id: d.id, row: idx }));
}

/** `issue`'s receipts that propose a user-impact class, oldest first by UTC epoch ns (`effectiveClass` folds them in order); fails closed on undecodable rows or unparseable timestamps. */
function classedOf(issue: string, receipts: ReadonlyArray<ListedReceipt>): Latest[] {
  return receipts
    .map((c, idx) => ({ idx, d: unwrap(decodeListedReceipt(c, issue)) }))
    .filter(({ d }) => d.receipt.issue === issue && d.receipt.user_impact !== undefined)
    .sort((a, b) => (a.d.atNs < b.d.atNs ? -1 : a.d.atNs > b.d.atNs ? 1 : a.idx - b.idx))
    .map(({ d }) => ({ receipt: d.receipt, version: d.version, at: d.at, id: d.id }));
}

const uRank = (u: UClass): number => U_CLASSES.indexOf(u);
const uGuarded = (u: UClass): boolean => (GUARDED_CLASSES as readonly UClass[]).includes(u);

/**
 * Effective user-impact class for the current head: stale/unverified receipts can only raise
 * (so a later commit never drops an earlier guarded U2/U3), and only a head-bound verified
 * receipt can establish an unguarded class or lower a guarded one (via a matching v3
 * `gate:lower_impact` mandate stamp or, before `proseCutoverAt`, a human grant).
 */
function effectiveClassForHead(
  items: ReadonlyArray<{
    readonly receipt: GateReceipt;
    readonly at?: string | undefined;
    readonly valid: boolean;
    readonly canLower: boolean;
  }>,
  opts?: { readonly issue?: string | undefined; readonly proseCutoverAt?: string | undefined; readonly requireMandate?: boolean | undefined },
): {
  readonly cls: UClass | undefined;
  readonly stale: boolean;
} {
  if (items.length === 0) return { cls: undefined, stale: false };
  if (!items.some((i) => i.valid)) return { cls: undefined, stale: true };
  let cls: UClass | undefined;
  for (const { receipt, at, valid, canLower } of items) {
    const next = receipt.user_impact;
    if (next === undefined) continue;
    const passing = receipt.verdict === "PASS" || receipt.verdict === "AMENDED";
    if (cls === undefined || uRank(next) >= uRank(cls)) cls = next;
    else if (
      valid &&
      canLower &&
      passing &&
      (!uGuarded(cls) ||
        lowerImpactGrantGap(receipt, next, {
          issue: opts?.issue,
          at,
          proseCutoverAt: opts?.proseCutoverAt,
          requireMandate: opts?.requireMandate,
        }) === null)
    ) {
      cls = next;
    }
  }
  return { cls, stale: false };
}

/** The review-report@1 evidence on a receipt that reviewed `surface` against its own vocabulary. */
function reportsFor(receipt: GateReceipt, surface: Pick<MatchedSurface, "name" | "class_taxonomy">) {
  return receipt.evidence.filter(isGateReviewReportEvidence).filter((e) => e.report.surface === surface.name && e.report.reviewer.vocabulary.path === surface.class_taxonomy);
}

/** An earlier review that still answers for a surface, or why none does; `unnamed` when no earlier review speaks of it at all. */
type Carried = { readonly from: Latest; readonly commit: string } | { readonly why: string; readonly unnamed?: true };

/** The path globs of `surface` matched against `paths`, on either registry side. */
const surfacePaths = (sides: ReadonlyArray<SurfacesFile | null>, surface: string, paths: readonly string[]): string[] =>
  sides.flatMap((reg) => (reg === null ? [] : matchSurfaces(reg, paths).filter((s) => s.name === surface).flatMap((s) => s.matched_files)));

/** Where a finding's `file` names no file at one of `revs`, or null: a path deleted or moved may name what is now a file of another surface. */
async function namesNoFile(g: Git, top: string, file: string, revs: readonly string[]): Promise<string | null> {
  for (const rev of revs) {
    const kind = await run(g, top, ["cat-file", "-t", `${rev}:${posix.normalize(file)}`]);
    if (!ok(kind) || kind.stdout.toString("utf8").trim() !== "blob") return `${JSON.stringify(file)}, which names no file at ${rev.slice(0, 12)}`;
  }
  return null;
}

/**
 * The earlier review of `surface` that a scoped re-review leaves standing. `history` is the gate's earlier
 * receipts, newest first. The newest one with a report on the surface decides, and a receipt newer than it is
 * passed over only when it is known to say nothing against the surface: its evidence verifies, each open
 * blocking or major finding it holds names a file, at the commit it reviewed and at the head, that the surface
 * does not match, and a `BLOCKING` one holds a finding in another surface's report that was open when it was
 * recorded. `openFindings` says which are open. Anything else refuses, so an older pass is never read past a
 * newer block that could be about the surface.
 *
 * The deciding receipt stands when its artifact verifies, every report it holds on the surface passes at the
 * commit it was recorded on, that commit is in the head's history, and nothing of the surface changed since:
 * no path its globs match on either registry side, not its vocabulary, not the registry, no door it links.
 * The same is asked from the commit each of those reports read, which a merge may separate from the receipt's.
 * Paths are held on both ends of the change: `commit..head`, and the two merge-bases, since a merge that
 * takes in the base and drops its edits to the surface changes the pull request's diff and not the files.
 * The review is then held to the history and the bar a receipt at the head is held to (`surfaceReviewGap`).
 */
async function carriedReview(
  surface: Pick<MatchedSurface, "name" | "class_taxonomy">,
  history: ReadonlyArray<Latest>,
  clean: boolean,
  on: {
    readonly g: Git;
    readonly top: string;
    readonly tip: string;
    readonly head: string;
    readonly registry: string;
    /** The verified branch the change lands on, without which no merge is read past. */
    readonly landing: Landing | undefined;
    readonly sides: ReadonlyArray<SurfacesFile | null>;
    /** Judges a receipt's reports on `source` as of `commit`, by the rules a report at the head is held to: the effort is the one that surface's own bar asks for. */
    readonly judging: (commit: string, source: string) => Checking;
    /** Whether the bytes a receipt was recorded over still verify. */
    readonly verifies: (artifact: GateArtifact) => Promise<boolean>;
    /** Why a door the surface links is not known to be untouched since `commit`, or null. */
    readonly doorGap: (commit: string, baseMoved: boolean) => Promise<string | null>;
  },
): Promise<Carried> {
  const { g, top, head, sides } = on;
  const { name } = surface;
  for (const from of history) {
    const r = from.receipt;
    const reports = r.evidence.filter(isGateReviewReportEvidence);
    const own = reports.filter((e) => e.report.surface === name);
    // A skip, or a plain pass, that reviewed nothing says nothing of any surface.
    if (reports.length === 0 && r.verdict !== "BLOCKING") continue;
    const at = `the review recorded ${from.at}`;
    if (r.verdict === "SKIPPED") return { why: `${at} is SKIPPED and carries reports` };
    const a = r.artifact;
    if (a._tag !== "git" || a.commit === undefined) return { why: `${at} names no commit` };
    const commit = a.commit.toLowerCase();
    const checking = on.judging(commit, name);
    const bad = await badDigest(checking, r.evidence);
    if (bad !== null) return { why: `${at}: ${bad}` };
    const elsewhere = await Promise.all(reports.filter((e) => !own.includes(e)).map((e) => openFindings(on.judging(commit, e.report.surface), from, e.report)));
    for (const f of elsewhere.flatMap((o) => o.now)) {
      const file = posix.normalize(f.file);
      if (surfacePaths(sides, name, [file]).length > 0) return { why: `${at} has an open finding on ${file}` };
      const lost = await namesNoFile(g, top, f.file, [commit, head]);
      if (lost !== null) return { why: `${at} has an open finding on ${lost}, so it may be about ${name}` };
    }
    const read: string[] = [];
    if (own.length > 0) {
      const judged = await judgeReports(checking, from, own);
      if ("failed" in judged) return { why: `${at} does not pass for ${name}: ${judged.failed.why ?? judged.failed.status}` };
      read.push(...judged.heads);
    }
    // As of the block: an endorsement given later does not undo why the reviewer blocked, and one given before never was why.
    if (r.verdict === "BLOCKING" && !elsewhere.some((o) => o.then.length > 0)) return { why: `${at} is BLOCKING with no finding elsewhere to explain it` };
    if (own.length === 0) continue;

    if (clean && r.verdict !== "PASS") return { why: `${at} is ${r.verdict}, not PASS` };
    if (reportsFor(r, surface).length !== own.length) return { why: `${at} used another vocabulary for ${name}` };
    if (!(await on.verifies(a))) return { why: `${at}: its artifact does not verify` };
    if (!(await isAncestor(g, top, commit, head))) return { why: `${at} is at ${commit.slice(0, 12)}, which is not in the head's history` };
    const forkNow = await soleMergeBase(g, top, on.tip, head);
    const governing = [posix.normalize(on.registry), posix.normalize(surface.class_taxonomy)];
    // A receipt may carry a report from before a merge, so the surface is held from each commit a report read too.
    for (const start of new Set([...read, commit])) {
      const short = start.slice(0, 12);
      const forkThen = await soleMergeBase(g, top, on.tip, start);
      if (forkThen === null || forkNow === null) return { why: `git names no single commit where ${short} left the base` };
      for (const [a1, b1, what] of [
        [start, head, "changed"],
        [forkThen, forkNow, "changed on the base and merged in"],
      ] as const) {
        if (a1 === b1) continue;
        const since = await changedBetween(g, top, a1, b1);
        if (since === null) return { why: `git could not list the changes since ${short}` };
        const touched = [...new Set([...surfacePaths(sides, name, since), ...since.filter((p) => governing.includes(p))])];
        if (touched.length > 0) return { why: `${touched.length} path(s) of ${name} ${what} since it was reviewed at ${short} (${touched.slice(0, 3).join(", ")})` };
      }
      const door = await on.doorGap(start, forkThen !== forkNow);
      if (door !== null) return { why: door };
    }
    const gap = await surfaceReviewGap(g, top, commit, head, {
      landing: on.landing,
      registry: on.registry,
      by: judgedBy({ evidence: own }),
      ofSurface: (paths) => [...new Set(surfacePaths(sides, name, paths))],
    });
    if (gap !== null) return { why: `${at} is at ${commit.slice(0, 12)}, and ${gap}` };
    return { from, commit };
  }
  return { why: `no earlier review names ${name}`, unnamed: true };
}

/** A gate named for a review: `review` is one of its kebab segments (`adversarial-review`); an external review gate is judged apart. */
const isReviewGate = (gate: string): boolean => !EXTERNAL_REVIEW_GATES.has(gate) && gate.split("-").includes("review");

/**
 * One bar gate's status before head binding. A review gate, and any `:<effort>` qualifier, passes
 * only on a receipt carrying a review-report@1 for this surface (at that effort or above): the
 * skill, reviewer-identity and freshness checks run only on a report, so a bare verdict would skip
 * them all. `:clean` passes only on a `PASS`; any other qualifier never passes. A receipt that carries reports must carry one for this surface and its
 * vocabulary, qualified or not, except that `carry` may answer with an earlier review of a surface the
 * latest one does not name; the latest is then judged without this surface's effort, which the earlier
 * report owes instead. `unnamed` marks a `wrong-surface` for a surface no review, latest or earlier, speaks of.
 */
async function judgeBarGate(
  surface: Pick<MatchedSurface, "name" | "class_taxonomy">,
  gate: string,
  qualifier: string | undefined,
  latest: Latest | undefined,
  judge: (requiredEffort: GateReviewEffort | undefined) => Promise<Judged>,
  carry: (requiredEffort: GateReviewEffort | undefined, clean: boolean) => Promise<Carried>,
): Promise<{ readonly status: string; readonly why?: string | undefined; readonly carried?: Extract<Carried, { readonly from: Latest }> | undefined; readonly unnamed?: true | undefined }> {
  if (EXTERNAL_REVIEW_GATES.has(gate)) {
    // An external review carries no review-report@1, so it has no effort to judge: only `:clean` is read.
    if (qualifier !== undefined && qualifier !== CLEAN_QUALIFIER) {
      return { status: "unjudged", why: `the :${qualifier} qualifier is not one eris judges on the external ${gate} gate (only :${CLEAN_QUALIFIER}), so it never unlocks` };
    }
    const judged = await judge(undefined);
    if (judged.status !== "pass" || latest === undefined) return judged;
    if (qualifier === CLEAN_QUALIFIER && latest.receipt.verdict !== "PASS") return { status: "not-clean", why: `the latest receipt is ${latest.receipt.verdict}, not PASS; re-run it clean and record PASS` };
    return judged;
  }
  const effort = (GATE_REVIEW_EFFORTS as readonly string[]).includes(qualifier ?? "") ? (qualifier as GateReviewEffort) : undefined;
  if (qualifier !== undefined && effort === undefined && qualifier !== CLEAN_QUALIFIER) {
    return { status: "unjudged", why: `the :${qualifier} qualifier is not one eris judges (${[...GATE_REVIEW_EFFORTS, CLEAN_QUALIFIER].join(", ")}), so it never unlocks` };
  }
  const reports: ReadonlyArray<GateReviewReportEvidence> = latest?.receipt.evidence.filter(isGateReviewReportEvidence) ?? [];
  const reviewed = reports.length > 0;
  const elsewhere = isReviewGate(gate) && reviewed && !reports.some((e) => e.report.surface === surface.name);
  const judged = await judge(elsewhere ? undefined : effort);
  if (judged.status !== "pass" || latest === undefined) return judged;
  const fix = `record ${gate} with a review-report@1 for surface ${surface.name} (vocabulary ${surface.class_taxonomy})${effort !== undefined ? ` at effort ${effort} or above` : ""}`;
  if ((effort !== undefined || isReviewGate(gate)) && !reviewed) return { status: "no-report", why: `the receipt carries no review-report@1; ${fix}` };
  const carried = elsewhere ? await carry(effort, qualifier === CLEAN_QUALIFIER) : undefined;
  if (reviewed && reportsFor(latest.receipt, surface).length === 0 && !(carried !== undefined && "from" in carried)) {
    const earlier = carried !== undefined ? `, and no earlier one stands for it (${carried.why})` : "";
    return { status: "wrong-surface", why: `no review-report@1 on the receipt names surface ${surface.name} and vocabulary ${surface.class_taxonomy}${earlier}; ${fix}`, unnamed: carried !== undefined && "unnamed" in carried ? carried.unnamed : undefined };
  }
  if (qualifier === CLEAN_QUALIFIER && latest.receipt.verdict !== "PASS") return { status: "not-clean", why: `the latest receipt is ${latest.receipt.verdict}, not PASS; re-run it clean and record PASS` };
  return carried !== undefined && "from" in carried ? { ...judged, carried } : judged;
}

/** Head binding target for `humanSignoff` / `gateHumanSignoff`: requires a git artifact bound to `headSha` (relative to `base`). */
export interface HumanSignoffHead {
  readonly headSha: string;
  readonly base: string;
  readonly repo?: string | undefined;
}

/** The issue's latest receipt for `gate` and, when it is a passing human-granted receipt bound to `head` (or checkout `HEAD` when omitted), its artifact bytes. */
export async function humanSignoff(
  input: Pick<UnlockInput, "ep" | "g" | "cwd" | "readRetry" | "reviews"> & {
    readonly head?: HumanSignoffHead | undefined;
  },
  issue: string,
  gate: string,
): Promise<Signoff> {
  const listing = unwrap(await retryRateLimited(() => listReceipts(input.ep, issue), input.readRetry));
  assertValidListing(issue, listing.invalid, `judge ${gate} sign-off fail-open`, "checking human sign-off");
  const l = latestByGate(issue, listing.receipts).get(gate);
  if (l === undefined) return { why: "missing" };
  const { receipts: issueReceipts, receiptAt } = listingReceiptsWithAt(listing.receipts, issue);
  const top = await repoRoot(input.g, input.cwd);
  const targetHead = input.head !== undefined ? input.head.headSha : top === null ? null : await revParse(input.g, "HEAD", top);
  const expectedRepo = input.head?.repo ?? (top === null ? "" : ((await originSlug(input.g, top)) ?? ""));
  const atHead: CheckInput["head"] | undefined =
    input.head !== undefined
      ? { headSha: input.head.headSha, headSource: "--head-sha", base: input.head.base, repo: expectedRepo }
      : targetHead !== null
        ? { headSha: targetHead, headSource: "checkout HEAD", repo: expectedRepo }
        : undefined;
  const judged = await statusOf(
    {
      input: {
        ep: input.ep,
        g: input.g,
        cwd: input.cwd,
        issue,
        reviews: input.reviews,
        issueReceipts,
        receiptAt,
        mandateActive: listing.mandateActive,
        proseCutoverAt: listing.proseCutoverAt,
        ...(atHead !== undefined ? { head: atHead } : {}),
      },
      digests: new Map(),
      fresh: new Map(),
      skills: {},
      gitRepos: [],
    },
    l,
    null,
  );
  let why = humanGrantGap(l, judged.status, {
    issue,
    expectedScope: doorSignoffScope(gate, issue),
    proseCutoverAt: listing.proseCutoverAt,
    requireMandate: listing.mandateActive === true,
  });
  if (why === null) {
    if (top === null) return { why: `stale-head (${input.cwd} is not inside a git checkout)` };
    if (targetHead === null) return { why: "stale-head (HEAD does not resolve)" };
    const b = await boundToHead(input.g, top, l.receipt.artifact, targetHead);
    if (!b.bound) why = `stale-head (${b.why})`;
  }
  return { why, bytes: why === null ? judged.bytes : undefined };
}

export async function checkUnlock(input: UnlockInput): Promise<Decision> {
  if (input.doctrine.read !== null) {
    const bad = invalidDoctrine(input.doctrine.file, input.doctrine.read);
    if (bad !== null) stop(bad);
  }
  const g = input.g;
  const top = await repoRoot(g, input.cwd);
  if (top === null) return unresolved(`${input.cwd} is not inside a git checkout`, "Run check --unlock from a checkout of the changed repo.");
  const tip = await revParse(g, input.base, top);
  if (tip === null) return unresolved(`base ${input.base}: does not name a commit in this checkout`);
  const checkout = await revParse(g, "HEAD", top);
  if (checkout === null) return unresolved("HEAD does not resolve", "Run check --unlock from a checkout with a commit.");
  if (input.announce !== undefined && input.headSha !== undefined && !SHA_40.test(input.headSha)) {
    return unresolved(
      `--head-sha ${input.headSha} is not a full 40-hex commit sha: an announcement at it would spend budget no check can read`,
      'Pass the PR head\'s full sha: --head-sha "$(git rev-parse HEAD)".',
    );
  }
  let expectedHead = input.headSha;
  let target: string | undefined;
  if (input.pr !== undefined) {
    if (!Number.isSafeInteger(input.pr) || input.pr <= 0) {
      return unresolved(`--pr ${input.pr}: not a positive pull request number`, "Pass --pr <N> with a valid pull request number.");
    }
    if (input.headSha !== undefined && !SHA_40.test(input.headSha)) {
      return unresolved(`head ${input.headSha}: not a full 40-hex commit sha`);
    }
    if (input.prHeadVerified === true && input.headSha !== undefined) {
      expectedHead = input.headSha.toLowerCase();
    } else {
      const { oid: prHead, target: prTarget } = await resolvePrHead(g, top, input.pr);
      target = prTarget;
      if (input.headSha !== undefined && input.headSha.toLowerCase() !== prHead) {
        return unresolved(
          `--head-sha ${input.headSha.slice(0, 12)} does not match PR #${input.pr} head ${prHead.slice(0, 12)}`,
          `Run from the PR #${input.pr} head (gh pr checkout ${input.pr}) or omit --head-sha to verify against the PR head.`,
        );
      }
      expectedHead = prHead;
    }
  }
  const head = expectedHead === undefined ? checkout : await verifiedHeadSha(g, top, expectedHead, checkout, tip, input.pr);
  if (input.action === "merge" && input.pr !== undefined && target !== undefined) {
    // Before any answer: a base off the branch the pull request targets can hide even that anything is crossed.
    const gap = await baseGap(g, top, tip, head, input.pr, target);
    if (gap !== null) return unresolved(`--pr ${input.pr}: ${gap}`, "Judge the pull request from the branch it targets.");
  }
  const left = await forkOf(g, top, tip, "HEAD");
  if (left.sha === undefined) return unresolved(`base ${input.base}: ${left.why}`, left.fix);
  const fork = left.sha;
  const committed = await changedBetween(g, top, fork, "HEAD");
  const tracked = await changedPaths(g, top, fork);
  const untracked = await untrackedFiles(g, top);
  if (committed === null || tracked === null || untracked === null) return unresolved("git could not list the changes", "Re-run; check 'git status' works in this checkout.");
  const changed = [...new Set([...committed, ...tracked, ...untracked])].sort();

  // Check registry + ancestor symlinks before decoding, so a symlinked registry never reads as YAML or "no registry".
  await assertRegularGovernanceTree(g, top, fork, "merge-base", input.registry, null);
  await assertRegularGovernanceTree(g, top, "HEAD", "HEAD", input.registry, null);
  // The bar is the merge-base's registry; the head's is read only to find surfaces it adds.
  const baseRegistry = await registryAt(g, top, fork, input.registry);
  const headRegistry = await registryAt(g, top, "HEAD", input.registry);
  if (input.registryExplicit === true && baseRegistry === null && headRegistry === null) {
    surfacesInvalid(input.registry, "does not exist at merge-base or HEAD (explicit --registry must name a file)");
  }
  // Check vocabularies, registered skill dirs/files, and their ancestor dirs on every run —
  // strictly against git tree entries so standing working-tree differences never break unrelated diffs.
  if (baseRegistry !== null) await assertRegularGovernanceTree(g, top, fork, "merge-base", input.registry, baseRegistry);
  if (headRegistry !== null) await assertRegularGovernanceTree(g, top, "HEAD", "HEAD", input.registry, headRegistry);
  const fromBase = baseRegistry === null ? [] : matchSurfaces(baseRegistry, changed);
  const fromHead = headRegistry === null ? [] : matchSurfaces(headRegistry, changed);
  const names = [...new Set([...fromBase, ...fromHead].map((s) => s.name))].sort();
  const governed = governancePaths(input.registry, [baseRegistry, headRegistry], changed);
  const linked = input.action === "merge" ? linkedDoors(baseRegistry) : new Map<string, string>();
  const doorFacts = await readLinkedDoors(
    linked,
    input.changeImpact,
    { cwd: input.cwd, base: input.base, headSha: head, env: g.env },
    input.registry,
  );
  for (const r of doorFacts.reached) input.out(`@reach\t${r.surface}\t${r.door}\t${r.via}`);
  // Surfaces a linked door crosses (reached, or removed/altered) that no path does: they add a bar and lock check, never a baseline or budget.
  const doorSurfaces = [
    ...doorFacts.reached.map((r) => r.surface),
    ...doorFacts.changed.map((id) => linked.get(id)).filter((s): s is string => s !== undefined),
  ];
  const reachOnly = [...new Set(doorSurfaces)].filter((s) => !names.includes(s)).sort();
  const crossings = [...names, ...reachOnly];
  let policyMatches: readonly MatchedGatesPolicyRule[] = [];
  let policyGoverned: readonly string[] = [];
  let policyDeleted = false;
  if (input.action === "merge") {
    const [basePolicy, tipPolicy, headPolicy] = await Promise.all([
      gatesPolicyAt(g, top, fork, "merge-base"),
      tip === fork ? Promise.resolve(null) : gatesPolicyAt(g, top, tip, "base"),
      gatesPolicyAt(g, top, "HEAD", "HEAD"),
    ]);
    await assertRegularGatesPolicyTree(g, top, fork, "merge-base", basePolicy);
    if (tip !== fork) await assertRegularGatesPolicyTree(g, top, tip, "base", tipPolicy);
    await assertRegularGatesPolicyTree(g, top, "HEAD", "HEAD", headPolicy);
    const wtPolicy = worktreeGatesPolicy(top);
    const headBranch = input.headBranch ?? (await currentBranch(g, top));
    const surfaceTaxonomies: Record<string, string> = {};
    for (const reg of [headRegistry, baseRegistry]) {
      if (reg === null) continue;
      for (const [sName, spec] of Object.entries(reg.surfaces)) {
        surfaceTaxonomies[sName] = vocabularyPath(sName, spec);
      }
    }
    policyGoverned = gatesPolicyGovernancePaths([basePolicy, tipPolicy, headPolicy, wtPolicy], changed);
    policyDeleted = (basePolicy !== null && (headPolicy === null || wtPolicy === null)) || (headPolicy !== null && wtPolicy === null);
    const sides = [tipPolicy, basePolicy, headPolicy, wtPolicy]
      .filter((p): p is GatesPolicyFile => p !== null)
      .map((p) => matchGatesPolicy(p, { changedFiles: changed, crossedSurfaces: crossings, branch: headBranch, labels: input.labels, surfaceTaxonomies }));
    policyMatches = unionGatesPolicyMatches(sides);
  }
  const origin = await originSlug(g, top);
  const never = hardRule(input.action, { target: input.target, effectKind: input.effectKind, origin });
  if (input.repo !== undefined && origin !== null && input.repo.toLowerCase() !== origin.toLowerCase()) {
    return unresolved(`expected repo ${input.repo} does not match checkout origin ${origin}`, "Run check --unlock from a checkout of the target repository.");
  }
  const nothingCrossed =
    crossings.length === 0 &&
    governed.length === 0 &&
    doorFacts.changed.length === 0 &&
    policyMatches.length === 0 &&
    policyGoverned.length === 0 &&
    !policyDeleted &&
    never === null;
  // A diff that crosses nothing owes nothing, unless its base may hide what it crosses: `--pr` was held to
  // its target above; anything else judged off the default branch asks GitHub which branch it targets.
  const baseHeld = input.action !== "merge" || target !== undefined || !nothingCrossed || (await onDefaultBranch(g, top, tip));
  const listedRepo = input.repo ?? origin;
  const reasons: string[] = [];
  if (input.action === "merge" && listedRepo !== null && !(nothingCrossed && baseHeld)) {
    const contained = await readContained(g, top, listedRepo, { tip, head, pr: input.pr });
    if ("why" in contained) {
      reasons.push(`the open pull requests this diff may carry are not known: ${contained.why}`);
    } else if (contained.pulls.length > 0) {
      for (const p of contained.pulls) input.out(`@contains\t#${p.number}\t${p.head.slice(0, 12)}`);
      const named = contained.pulls.map((p) => `#${p.number}`).join(", ");
      reasons.push(
        `open pull request ${named} owns commits in this diff, so this merge would ship them on this issue's receipts: merge ${named} first, or give the stacked pull request the branch it is stacked on as its base` +
          (input.pr === undefined ? " (pass --pr <N> if one of them is the pull request judged here)" : ""),
      );
    }
  }
  if (nothingCrossed && reasons.length === 0) {
    if (input.action === "merge" && input.pr === undefined && baseHeld && listedRepo !== null) {
      input.warn(`WARN no --pr, so --base ${input.base} was not checked against the branch the pull request targets`);
    }
    input.out(`@unlock\tnot-needed\t${input.action}`);
    return "not-needed";
  }

  // Empty string fails closed inside review-report judging when neither `input.repo` nor a hosted `origin` exists.
  const expectedRepo = input.repo ?? origin ?? "";
  const read = input.doctrine.read;
  const listing =
    input.expect !== undefined && input.expect.length > 0
      ? await readListing({
          ep: input.ep,
          issue: input.issue,
          expect: input.expect,
          expectDelaysMs: input.expectDelaysMs,
          sleep: input.sleep ?? ((ms: number) => Bun.sleep(ms)),
          readRetry: input.readRetry,
        })
      : unwrap(await retryRateLimited(() => listReceipts(input.ep, input.issue), input.readRetry));
  assertValidListing(input.issue, listing.invalid, "judge unlock fail-open", "running 'eris gate check --unlock'");
  const latest = latestByGate(input.issue, listing.receipts);
  const digests: Checking["digests"] = new Map();
  const fresh: NonNullable<Checking["fresh"]> = new Map();
  const skills: NonNullable<Checking["skills"]> = {};
  // A review report counts only under a review skill the merge-base registry names, never one the PR registers.
  const reviewSkills = Object.keys(baseRegistry?.review_skills ?? {}).sort();
  // Fail closed when neither merge-base `.claude/surfaces.yml` nor the build (`reviews.skills`) names review skills.
  const policyReviewSkills = baseRegistry?.review_skills !== undefined ? reviewSkills : input.reviews?.skills !== undefined ? undefined : [];
  const { receipts: issueReceipts, receiptAt: issueReceiptAt } = listingReceiptsWithAt(listing.receipts, input.issue);
  // A merge ships the change; a deploy or an effect runs the whole tree at the head, so only a merge reads past
  // a merge of the base, and only once `--pr` or the CI event has named the branch the change lands on. Under
  // `--pr` that is the branch's own tip: `--base` may be any commit merged into it, a side branch's included.
  const landsOn = input.action !== "merge" || input.pr === undefined ? null : target !== undefined ? await revParse(g, `refs/remotes/origin/${target}`, top) : input.prHeadVerified === true ? tip : null;
  const landing: Landing | undefined = landsOn === null ? undefined : { tip: landsOn, registry: input.registry };
  const doorIds = [...new Set([...doorFacts.reached.map((r) => r.door), ...doorFacts.changed])].sort();
  const unjudged = new Map<string, Promise<string | null>>();
  /** Whether a judgement of the change (a bar gate's or a sign-off's) speaks for `head`: bound to it, and made against all that it is held to here. */
  const speaksFor = async (receipt: GateReceipt): Promise<CommitBound & { readonly moved?: boolean }> => {
    const { gate, artifact } = receipt;
    if (artifact._tag !== "git" || artifact.commit === undefined) return { bound: false, why: "the receipt names no commit (a file artifact)" };
    const b = await gateBoundToHead(g, top, gate, artifact.commit, head, landing, judgedBy(receipt));
    if (!b.bound) return { ...b, moved: true };
    const commit = artifact.commit.toLowerCase();
    const gap = unjudged.get(commit) ?? unjudgedCrossing(g, top, commit, { tip, fork, registry: input.registry, doors: doorIds });
    unjudged.set(commit, gap);
    const why = await gap;
    return why === null ? b : { bound: false, why };
  };
  /** Whether the code has moved past a review with this binding. A blocking one is not outrun by a merge that leaves the code it blocked as it was. */
  const movedPast = (receipt: GateReceipt, b: CommitBound): boolean => !b.bound && !(receipt.verdict === "BLOCKING" && b.sameCode === true);
  const atHead: CheckInput["head"] = { headSha: head, headSource: "--head-sha", base: input.base, repo: expectedRepo, ...(landing !== undefined ? { landing } : {}) };
  const judgeOn = (
    issue: string,
    at?: CheckInput["head"],
    requiredEffort?: GateReviewEffort,
    extra?: {
      readonly issueReceipts?: ReadonlyArray<GateReceipt>;
      readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
      readonly mandateActive?: boolean | undefined;
      readonly proseCutoverAt?: string | undefined;
      readonly reviewSkills?: ReadonlyArray<string> | undefined;
      readonly overrideReviewSkills?: boolean | undefined;
    },
  ): Checking => ({
    input: {
      ep: input.ep,
      g,
      cwd: input.cwd,
      issue,
      warn: input.warn,
      reviews: input.reviews,
      ...((extra?.overrideReviewSkills === true ? extra.reviewSkills : reviewSkills) !== undefined
        ? { reviewSkills: extra?.overrideReviewSkills === true ? extra.reviewSkills : reviewSkills }
        : {}),
      mandateActive: extra?.mandateActive ?? listing.mandateActive,
      proseCutoverAt: extra?.proseCutoverAt ?? listing.proseCutoverAt,
      ...(at !== undefined ? { head: at } : {}),
      ...(requiredEffort !== undefined ? { requiredEffort } : {}),
      ...(extra?.issueReceipts !== undefined
        ? { issueReceipts: extra.issueReceipts, ...(extra.receiptAt !== undefined ? { receiptAt: extra.receiptAt } : {}) }
        : issue === input.issue
          ? { issueReceipts, receiptAt: issueReceiptAt }
          : {}),
    },
    digests,
    fresh,
    skills,
    gitRepos: [],
  });

  const posture = activePosture(read);
  const raise = posture?.policy?.signoff?.raise;
  let lockedSurface = false;
  let twoWayHuman = false;
  let unlockNotOn = false;
  let barGateFailed = false;
  let auditFailed = false;
  let announceMissing = false;

  /** Read a surface's ledger and print its lock; a locked surface adds its reason; an open ledger fails closed on any broken receipt marker (`invalid > 0`) or undecodable structured receipt. */
  const readLock = async (name: string, ledger: string | undefined) => {
    const ledgerListing = ledger === undefined ? undefined : unwrap(await retryRateLimited(() => listReceipts(input.ep, ledger), input.readRetry));
    const ledgerReceipts = ledgerListing?.receipts;
    const lock =
      ledger === undefined || ledgerReceipts === undefined
        ? { locked: false }
        : lockState(ledger, ledgerReceipts, {
            surface: name,
            proseCutoverAt: ledgerListing?.proseCutoverAt,
            requireMandate: ledgerListing?.mandateActive === true,
          });
    if (!lock.locked && ledger !== undefined && ledgerListing !== undefined) {
      assertOpenLedgerIntegrity(ledger, name, ledgerListing, "unlock");
    } else if (ledger !== undefined && ledgerListing !== undefined && (!Number.isSafeInteger(ledgerListing.invalid) || ledgerListing.invalid !== 0)) {
      const countLabel = Number.isSafeInteger(ledgerListing.invalid) && ledgerListing.invalid > 0 ? `${ledgerListing.invalid}` : "an invalid count of";
      input.warn(`WARN ${countLabel} comment(s) on ${ledger} carry a gate-receipt marker that does not decode; ignored`);
    }
    input.out(`@lock\t${lock.locked ? "locked" : "open"}\t${name}`);
    if (lock.locked) {
      lockedSurface = true;
      const l = lock as { actor?: string; at?: string; reason?: string };
      reasons.push(`${name}: locked${l.actor !== undefined ? ` by ${l.actor}` : ""}${l.at !== undefined ? ` on ${monDd(l.at, input.now)}` : ""}${l.reason !== undefined ? ` (${l.reason})` : ""}; 'eris surface unlock ${name}' lifts it`);
    }
    return { ledgerListing, ledgerReceipts, locked: lock.locked };
  };

  let governanceHuman = false;
  const governedSurfaces = new Set<string>();

  if (governed.length > 0) {
    // Evaluate monotone strictly against committed HEAD (matching headRegistry and verifiedHeadSha),
    // and fail closed when any governed path has uncommitted working-tree modifications.
    const sides = await readMonotoneSides({
      cwd: input.cwd,
      base: input.base,
      headRev: "HEAD",
      registry: input.registry,
      ...(input.registryExplicit !== undefined ? { registryExplicit: input.registryExplicit } : {}),
      g,
    });
    const dirtyTree = await changedPaths(g, top, "HEAD");
    if (dirtyTree === null) return unresolved("git could not check working tree against HEAD", "Re-run; check 'git status' works in this checkout.");
    const dirtyGoverned = governed.filter((p) => dirtyTree.includes(p) || untracked.includes(p));
    const rows = classifyMonotone(sides.base, sides.head, sides.changed).filter((d) => d.verdict !== "same");
    for (const p of governed) input.out(`@governance\t${p}`);
    for (const d of rows) input.out(`@monotone\t${rowLine(d)}`);
    if (baseRegistry !== null) {
      const vocabOwner = new Map<string, string[]>();
      for (const [name, spec] of Object.entries(baseRegistry.surfaces)) {
        const vp = posix.normalize(vocabularyPath(name, spec));
        const list = vocabOwner.get(vp) ?? [];
        list.push(name);
        vocabOwner.set(vp, list);
      }
      for (const d of rows) {
        if (d.scope === "surface" && Object.hasOwn(baseRegistry.surfaces, d.subject)) governedSurfaces.add(d.subject);
        else if (d.scope === "vocabulary") for (const n of vocabOwner.get(posix.normalize(d.subject)) ?? []) governedSurfaces.add(n);
        else if (d.scope === "review-skill") for (const n of Object.keys(baseRegistry.surfaces)) governedSurfaces.add(n);
      }
    }
    const tighter = rows.filter((d) => d.verdict === "tighter");
    const wider: Dim[] = rows.filter((d) => d.verdict === "wider");
    const summary = [...(tighter.length > 0 ? [`tighter: ${named(tighter)}`] : []), ...(wider.length > 0 ? [`wider: ${named(wider)}`] : [])];
    const strictlyTighter = dirtyGoverned.length === 0 && isStrictlyTighterGovernance(rows, sides);
    governanceHuman = !strictlyTighter;
    if (dirtyGoverned.length > 0) {
      reasons.push(`governance: ${dirtyGoverned.join(", ")} has uncommitted working-tree changes; commit governance edits before unlock`);
    }
    if (wider.length > 0) {
      reasons.push(`governance: ${governed.join(", ")} changed in this diff with ${wider.length} wider row(s) (${summary.join("; ")})`);
      const l = latest.get(SURFACE_WIDEN);
      const judged = l === undefined ? undefined : await statusOf(judgeOn(input.issue, atHead), l, null);
      let gap = humanGrantGap(l, judged?.status ?? "missing", {
        issue: input.issue,
        expectedScope: doorSignoffScope(SURFACE_WIDEN, input.issue),
        proseCutoverAt: listing.proseCutoverAt,
        requireMandate: listing.mandateActive === true,
      });
      if (gap === null && l !== undefined) {
        const b = await boundToHead(g, top, l.receipt.artifact, head);
        if (!b.bound) gap = `stale-head (${b.why})`;
      }
      const missed = gap === null && judged?.bytes !== undefined ? uncovered(wider, new TextDecoder().decode(judged.bytes)) : wider;
      if (missed.length > 0) reasons.push(`governance: ${missed.length} wider row(s) without a human surface-widen receipt covering them (${gap ?? "its artifact lacks them"}): ${named(missed)}`);
    } else if (governanceHuman && dirtyGoverned.length === 0) {
      reasons.push(
        `governance: ${governed.join(", ")} changed in this diff without qualifying as strictly tighter (${summary.length > 0 ? summary.join("; ") : "no monotone change"}): only strictly tighter governance diffs unlock without human sign-off`,
      );
    }
  }

  // A strictly-tighter governance-only diff crossing no surface or door owes no unlock bar unless a
  // hard rule applies, doctrine cannot be read / has validation problems / has no active posture / holds two-way merges, or an affected surface is locked.
  const doctrineInvalid = input.doctrine.read !== null && input.doctrine.read.problems.length > 0;
  const governanceOnlyTighter = governed.length > 0 && crossings.length === 0 && doorFacts.changed.length === 0 && !governanceHuman;
  if (governanceOnlyTighter && never === null) {
    if (input.doctrine.read === null) {
      reasons.push(`doctrine ${input.doctrine.file} could not be read, so a governance diff stays human-signed`);
    } else if (doctrineInvalid) {
      reasons.push(`doctrine ${input.doctrine.file} has validation problems, so a governance diff stays human-signed`);
    } else if (posture === undefined) {
      reasons.push(`doctrine ${input.doctrine.file} has no active posture, so a governance diff stays human-signed`);
    } else if (posture.policy?.signoff?.["two-way"] === "human") {
      twoWayHuman = true;
      reasons.push(`doctrine ${posture.slug} sets signoff.two-way: human, so a governance diff stays human-signed`);
    }
    for (const name of [...governedSurfaces].sort()) {
      await readLock(name, baseRegistry?.surfaces[name]?.ledger);
    }
    if (policyMatches.length === 0 && policyGoverned.length === 0 && !policyDeleted && reasons.length === 0) {
      input.out(`@unlock\tnot-needed\t${input.action}`);
      return "not-needed";
    }
  }

  const df = latest.get(DEFINE_FUTURE);
  const scope = latest.get(SCOPE_GATE);
  const doored = input.action === "merge" && (crossings.length > 0 || doorFacts.changed.length > 0);
  const judgedDf = df === undefined || !doored ? undefined : await statusOf(judgeOn(input.issue, atHead), df, read);
  let dfStatus: string | undefined = judgedDf?.status;
  let dfStaleWhy: string | undefined;
  if (df !== undefined && dfStatus === "pass") {
    const b = await defineFutureBoundToPr(g, top, df.receipt, head, fork, expectedRepo, input.headBranch);
    if (!b.bound) {
      dfStatus = "stale-head";
      dfStaleWhy = b.why;
    }
  }
  const judgedScope = scope === undefined || !doored ? undefined : await statusOf(judgeOn(input.issue, atHead), scope, read);
  let scopeStatus: string | undefined = judgedScope?.status;
  let scopeStaleWhy: string | undefined;
  if (scope !== undefined && scopeStatus === "pass") {
    const b = await understandScopeBound(g, top, scope.receipt, head, fork, expectedRepo, input.headBranch);
    if (!b.bound) {
      scopeStatus = "stale-head";
      scopeStaleWhy = b.why;
    }
  }
  const history: { receipt: GateReceipt; bytes: Uint8Array | null }[] = [];
  const scopeHistory: { readonly receipt: GateReceipt; readonly bytes: Uint8Array | null; readonly badDigest?: boolean | undefined }[] = [];
  const classedItems: { readonly receipt: GateReceipt; readonly at: string; readonly valid: boolean; readonly canLower: boolean }[] = [];
  let impactStaleWhy: string | undefined;
  if (doored) {
    for (const r of gateReceiptsOf(input.issue, DEFINE_FUTURE, listing.receipts)) {
      history.push({ receipt: r, bytes: r.verdict === "SKIPPED" ? new Uint8Array() : await recordedBytes(input.ep, g, input.cwd, input.issue, r.artifact, input.readRetry) });
    }
    for (const r of gateReceiptsOf(input.issue, SCOPE_GATE, listing.receipts)) {
      const digestBad = (await badDigest(judgeOn(input.issue, atHead), r.evidence)) !== null;
      const bytes = r.verdict === "SKIPPED" ? new Uint8Array() : await recordedBytes(input.ep, g, input.cwd, input.issue, r.artifact, input.readRetry);
      scopeHistory.push({ receipt: r, bytes, ...(digestBad ? { badDigest: true } : {}) });
    }
    for (const item of classedOf(input.issue, listing.receipts)) {
      const passing = item.receipt.verdict === "PASS" || item.receipt.verdict === "AMENDED";
      const fileScope = item.receipt.gate === SCOPE_GATE && item.receipt.artifact._tag === "file" && passing;
      const b = fileScope
        ? await understandScopeBound(g, top, item.receipt, head, fork, expectedRepo, input.headBranch)
        : await boundToHead(g, top, item.receipt.artifact, head);
      if (!b.bound) {
        impactStaleWhy = `${item.receipt.gate} (${b.why})`;
        classedItems.push({ receipt: item.receipt, at: item.at, valid: false, canLower: false });
        continue;
      }
      const j = await statusOf(judgeOn(input.issue, atHead), item, read);
      const valid = j.status === "pass" || j.status === "skipped";
      if (!valid) impactStaleWhy = `${item.receipt.gate} (${j.status}${j.why !== undefined ? `: ${j.why}` : ""})`;
      // PR-range provenance keeps a file-backed understand-scope class valid across later PR commits,
      // but lowering an earlier class still requires strict head-binding on recorded-at.
      let canLower = valid;
      if (valid && fileScope) {
        const at = recordedAtOf(item.receipt);
        canLower = at !== null && (await commitBoundToHead(g, top, at.commit, head)).bound;
      }
      classedItems.push({ receipt: item.receipt, at: item.at, valid, canLower });
    }
  }
  const headClass = effectiveClassForHead(classedItems, {
    issue: input.issue,
    proseCutoverAt: listing.proseCutoverAt,
    requireMandate: listing.mandateActive === true,
  });
  const door = !doored
    ? undefined
    : mergeDoor({
        defineFuture: df === undefined || dfStatus === undefined ? undefined : { receipt: df.receipt, status: dfStatus, bytes: judgedDf?.bytes },
        defineFutures: history,
        understandScope:
          scope === undefined || scopeStatus === undefined
            ? undefined
            : { receipt: scope.receipt, status: scopeStatus, bytes: judgedScope?.bytes ?? (scopeStatus === "pass" ? null : undefined) },
        understandScopes: scopeHistory,
        classed: classedItems.map((i) => i.receipt),
        effectiveUClass: headClass,
        issue: input.issue,
        receiptAt: issueReceiptAt,
        proseCutoverAt: listing.proseCutoverAt,
        requireMandate: listing.mandateActive === true,
        policy: posture?.policy,
        posture: posture?.slug,
        crossings,
        changedDoors: doorFacts.changed,
      });
  let doorWhy: string | undefined;
  let doorFix: string | undefined;
  if (door?.door === "one-way") {
    if (door.source === `${DEFINE_FUTURE} stale-head`) {
      doorWhy = `${DEFINE_FUTURE}: stale-head${dfStaleWhy !== undefined ? ` (${dfStaleWhy})` : ""} (fell back to one-way)`;
      doorFix = `If this change is two-way, re-record define-future on a PR commit (committed note or verified file artifact recorded at a PR commit) and re-run: 'eris gate record define-future --issue ${input.issue} --verdict PASS --artifact <note-or-delta> --evidence "door: two-way (+0 -0 ~0)"'.`;
    } else if (dfStatus !== undefined && dfStatus !== "pass" && dfStatus !== "skipped" && door.source === `${DEFINE_FUTURE} ${dfStatus}`) {
      doorWhy = `${DEFINE_FUTURE}: ${dfStatus}${judgedDf?.why !== undefined ? ` (${judgedDf.why})` : ""} (fell back to one-way)`;
      doorFix = `If this change is two-way, record a passing define-future receipt (or a valid skip) on ${input.issue} and re-run: 'eris gate record define-future --issue ${input.issue} --verdict PASS --artifact <note-or-delta> --evidence "door: two-way (+0 -0 ~0)"'.`;
    } else if (door.source === `${SCOPE_GATE} stale-head`) {
      doorWhy = `${SCOPE_GATE}: stale-head${scopeStaleWhy !== undefined ? ` (${scopeStaleWhy})` : ""} (fell back to one-way)`;
      doorFix = `If this change is two-way, re-record understand-scope on a committed PR note and re-run: 'eris gate record understand-scope --issue ${input.issue} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1'.`;
    } else if (scopeStatus !== undefined && scopeStatus !== "pass" && scopeStatus !== "skipped" && door.source === `${SCOPE_GATE} ${scopeStatus}`) {
      doorWhy = `${SCOPE_GATE}: ${scopeStatus}${judgedScope?.why !== undefined ? ` (${judgedScope.why})` : ""} (fell back to one-way)`;
      doorFix = `If this change is two-way, record a passing understand-scope receipt on ${input.issue} and re-run: 'eris gate record understand-scope --issue ${input.issue} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1'.`;
    } else if (door.source === `${SCOPE_GATE} history bad-digest` || door.source === `${SCOPE_GATE} history unverified`) {
      doorWhy = `${SCOPE_GATE}: ${door.source.slice(SCOPE_GATE.length + 1)} (fell back to one-way)`;
    } else if (door.source === "user-impact stale-head") {
      doorWhy = `user-impact: stale-head${impactStaleWhy !== undefined ? ` (${impactStaleWhy})` : ""} (fell back to one-way)`;
      doorFix = `If this change is two-way, record a head-bound user-impact classification on a committed PR note and re-run: 'eris gate record understand-scope --issue ${input.issue} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1'.`;
    } else if (door.source === "unclassified") {
      doorWhy = `user-impact: unclassified (no user_impact receipt on ${input.issue}; fell back to one-way)`;
      doorFix = `If this change is two-way, record a head-bound user-impact classification on a committed PR note and re-run: 'eris gate record understand-scope --issue ${input.issue} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1'.`;
    }
  }
  if (door !== undefined) input.out(`@door\t${door.door}\t${door.source}`);
  // A two-way merge crossing a tier-1 surface merges on its own gates, with no review bar;
  // it still honours each crossed/reached surface's lock, any non-tighter governance edit, readable doctrine, and a posture that holds two-way doors for a human.
  const twoWay = door?.door === "two-way" && !governanceHuman;
  const maxClassed = (items: ReadonlyArray<{ readonly receipt: GateReceipt }>): UClass | undefined => {
    let best: UClass | undefined;
    for (const { receipt } of items) {
      const next = receipt.user_impact;
      if (next !== undefined && (best === undefined || uRank(next) > uRank(best))) best = next;
    }
    return best;
  };
  const uClass = door === undefined ? undefined : (headClass.cls ?? maxClassed(classedItems));
  const reviewed = { policy: posture?.policy, door: twoWay ? "two-way" : "one-way", uClass } as const;
  if (door !== undefined && posture?.policy?.review !== undefined) {
    const r = resolveReviewMechanism({ ...reviewed, surfaces: crossings });
    input.out(`@review\t${r.mechanism}\t${r.source}`);
  }
  if (twoWay) {
    if (input.doctrine.read === null) {
      reasons.push(`doctrine ${input.doctrine.file} could not be read, so a two-way merge stays human-signed`);
    } else if (doctrineInvalid) {
      reasons.push(`doctrine ${input.doctrine.file} has validation problems, so a two-way merge stays human-signed`);
    } else if (posture === undefined) {
      reasons.push(`doctrine ${input.doctrine.file} has no active posture, so a two-way merge stays human-signed`);
    } else if (posture.policy?.signoff?.["two-way"] === "human") {
      twoWayHuman = true;
      reasons.push(`doctrine ${posture.slug} sets signoff.two-way: human, so a two-way merge is human-signed`);
    }
  }
  // The review bar's own switch: a two-way merge, strictly-tighter governance-only diff, or surface-free hard rule carries no bar.
  const hasBar = crossings.length > 0 || doorFacts.changed.length > 0 || governanceHuman;
  if (!twoWay && hasBar) {
    if (doctrineInvalid) reasons.push(`doctrine ${input.doctrine.file} has validation problems, so ${input.action} stays human-signed`);
    else if (posture?.policy?.signoff?.unlock !== "on") {
      unlockNotOn = true;
      reasons.push(`doctrine ${posture?.slug ?? "(none)"} does not set signoff.unlock: on`);
    }
  }
  let dispatch = false;
  let dispatchLinear = false;
  const barUsed: { readonly gate: string; readonly id: string | undefined; readonly receipt: GateReceipt | undefined }[] = [];
  const crossed: AnnouncedSurface[] = [];
  /** Why a door `surface` links, on either registry side, is not known to be untouched since `commit`, or null. */
  const doorGapSince = async (surface: string, commit: string, baseMoved: boolean): Promise<string | null> => {
    const own = [...new Set([baseRegistry, headRegistry].flatMap((reg) => reg?.surfaces[surface]?.entrypoints ?? []))];
    if (own.length === 0) return null;
    // A door reader compares a base with the checkout, so it cannot say what the base itself changed behind a door.
    if (baseMoved) return `${surface} links door(s) ${own.join(", ")}, and the change left the base elsewhere when it was reviewed at ${commit.slice(0, 12)}`;
    const impact = input.changeImpact === undefined ? null : await input.changeImpact({ cwd: input.cwd, base: commit, headSha: head, env: g.env });
    const doors = new Map((impact?.doors ?? []).map((d) => [d.id, d]));
    for (const id of own) {
      const d = doors.get(id);
      if (d === undefined) return `door ${id}, which ${surface} links, could not be compared with ${commit.slice(0, 12)}`;
      if (d.reaches !== undefined || d.change !== undefined) return `door ${id}, which ${surface} links, was changed or reached since ${commit.slice(0, 12)}`;
    }
    return null;
  };
  /** The bar `surface` sets for this action. */
  const barOf = (surface: Pick<MatchedSurface, "name" | "one_way_unlock">) =>
    unlockBar(surface, input.action, raise, input.action === "merge" ? unlockReviewGates({ ...reviewed, surfaces: [surface.name] }) : []);
  /** The highest effort the bar of `surface` asks of `gate`, or undefined when it asks none; `otherwise` for a surface the merge-base registry does not hold. */
  const effortOwed = (surface: string, gate: string, otherwise: GateReviewEffort | undefined): GateReviewEffort | undefined => {
    if (baseRegistry === null || !Object.hasOwn(baseRegistry.surfaces, surface)) return otherwise;
    const { one_way_unlock } = baseRegistry.surfaces[surface]!;
    const asked = barOf({ name: surface, ...(one_way_unlock !== undefined ? { one_way_unlock } : {}) }).gates.map(splitGate).filter(([base]) => base === gate);
    return GATE_REVIEW_EFFORTS[Math.max(...asked.map(([, qualifier]) => effortIndex(qualifier)))];
  };
  /** `gate`'s latest receipt judged for `surface`, against that surface's own name and vocabulary. */
  const judgeFor = (surface: Pick<MatchedSurface, "name" | "class_taxonomy">, gate: string) => {
    const { name } = surface;
    const [gateName, qualifier] = splitGate(gate);
    const l = latest.get(gateName);
    return judgeBarGate(
      surface,
      gateName,
      qualifier,
      l,
      (requiredEffort) => statusOf(judgeOn(input.issue, atHead, requiredEffort), l, read),
      (requiredEffort, clean) =>
        carriedReview(surface, gateHistory(input.issue, gateName, listing.receipts).slice(1), clean, {
          g,
          top,
          tip,
          head,
          registry: input.registry,
          landing,
          sides: [baseRegistry, headRegistry],
          judging: (commit, source) =>
            judgeOn(
              input.issue,
              { ...atHead, headSha: commit },
              source === name ? requiredEffort : effortOwed(source, gateName, requiredEffort),
            ),
          verifies: async (artifact) => (await recordedBytes(input.ep, g, input.cwd, input.issue, artifact, input.readRetry)) !== null,
          doorGap: (commit, baseMoved) => doorGapSince(name, commit, baseMoved),
        }),
    );
  };
  /**
   * The path-crossed surfaces whose reviews stand for `name`, a surface only reached through a door, at the bar
   * `gate` sets for it; or why they do not. A review is owed by the surface whose files changed, so it stands only
   * when the build places every changed file behind each reached door or clear of it, each one behind is a file of a
   * crossed merge-base surface, each surface that owns one passes `gate` as `name` asks it, and no other surface's
   * review left a finding open on one.
   */
  const coveredReview = async (name: string, gate: string): Promise<{ readonly owners: readonly string[]; readonly carried: readonly Extract<Carried, { readonly from: Latest }>[] } | { readonly why: string }> => {
    const altered = [...doorFacts.changed, ...doorFacts.added].filter((id) => linked.get(id) === name);
    if (altered.length > 0) return { why: `door ${altered.join(", ")}, which ${name} links, was added, removed or altered` };
    const bar = barPaths(input.registry, [baseRegistry, headRegistry], changed);
    if (bar.length > 0) return { why: `the change edits what surfaces are judged by (${bar.slice(0, 3).join(", ")})` };
    const reached = doorFacts.reached.filter((r) => r.surface === name);
    const unlisted = reached.filter((r) => r.through === undefined || r.through.length === 0).map((r) => r.door);
    if (reached.length === 0 || unlisted.length > 0) return { why: `this build does not list the changed files behind ${unlisted.join(", ") || name}` };
    for (const r of reached) {
      const placed = new Set([...(r.through ?? []), ...(r.clear ?? [])]);
      const denied = (r.clear ?? []).find((p) => r.via.endsWith(`(${p})`));
      if (denied !== undefined) return { why: `this build says ${denied} is both behind ${r.door} and clear of it` };
      const lost = changed.filter((p) => !placed.has(p));
      if (lost.length > 0) return { why: `this build does not say whether ${lost.slice(0, 3).join(", ")}${lost.length > 3 ? `, and ${lost.length - 3} more` : ""} is behind ${r.door}` };
    }
    const owners = new Map<string, MatchedSurface>();
    const behind = new Set(reached.flatMap((r) => r.through ?? []));
    for (const file of behind) {
      const own = fromBase.filter((s) => s.matched_files.includes(file));
      if (own.length === 0) return { why: `${file}, behind a door ${name} links, belongs to no surface this change crosses` };
      for (const s of own) owners.set(s.name, s);
    }
    const carried: Extract<Carried, { readonly from: Latest }>[] = [];
    for (const [owner, surface] of [...owners].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const judged = await judgeFor(surface, gate);
      if (judged.status !== "pass") return { why: `the review of ${owner} does not pass here: ${judged.status}${judged.why !== undefined ? `, ${judged.why}` : ""}` };
      if (judged.carried !== undefined) carried.push(judged.carried);
    }
    // An owner's review was judged above. Any other surface's finding stands however many reports follow it: none of those is judged here.
    const [gateName, qualifier] = splitGate(gate);
    /** The stricter of what `name` asks and what the bar of the surface that raised the finding asks. */
    const asked = (raisedBy: string) => GATE_REVIEW_EFFORTS[Math.max(effortIndex(qualifier), effortIndex(effortOwed(raisedBy, gateName, undefined)))];
    for (const from of gateHistory(input.issue, gateName, listing.receipts)) {
      const a = from.receipt.artifact;
      for (const { report } of from.receipt.evidence.filter(isGateReviewReportEvidence)) {
        if (a._tag !== "git" || a.commit === undefined) {
          // An owner's is refused by the head binding when it is the latest, and by `carriedReview` when it is not.
          if (owners.has(report.surface)) continue;
          return { why: `the review recorded ${from.at} names no commit` };
        }
        const commit = a.commit.toLowerCase();
        const { now } = await openFindings(judgeOn(input.issue, { ...atHead, headSha: commit }, asked(report.surface)), from, report);
        for (const f of now) {
          const at = `the review of ${report.surface} recorded ${from.at} has an open finding on`;
          if (!owners.has(report.surface) && behind.has(posix.normalize(f.file))) return { why: `${at} ${posix.normalize(f.file)}` };
          // `carriedReview` asked these two at the raising surface's own effort.
          if (surfacePaths([baseRegistry, headRegistry], name, [posix.normalize(f.file)]).length > 0) return { why: `${at} ${posix.normalize(f.file)}` };
          const lost = await namesNoFile(g, top, f.file, [commit, head]);
          if (lost !== null) return { why: `${at} ${lost}` };
        }
      }
    }
    return { owners: [...owners.keys()].sort(), carried };
  };
  /** Judge one bar gate owed to `surface`; a surface only reached through a door may rest on its files' owners (`coveredReview`). */
  const judgeGate = async (name: string, surface: Pick<MatchedSurface, "name" | "class_taxonomy">, gate: string) => {
    const [gateName] = splitGate(gate);
    const l = latest.get(gateName);
    const judged = await judgeFor(surface, gate);
    const covered = judged.status === "wrong-surface" && judged.unnamed === true && reachOnly.includes(name) && isReviewGate(gateName) ? await coveredReview(name, gate) : undefined;
    const owned = covered !== undefined && "owners" in covered ? covered : undefined;
    let status = owned !== undefined ? "pass" : judged.status;
    if (status === "pass" && l !== undefined) {
      const b = EXTERNAL_REVIEW_GATES.has(gateName) ? await externalBoundToHead(g, top, gateName, l.receipt, head, input.pr) : await speaksFor(l.receipt);
      if (!b.bound) {
        status = "stale-head";
        barGateFailed = true;
        reasons.push(`${name}: ${gate}: ${b.why}`);
      }
    } else if (status !== "pass") {
      barGateFailed = true;
      const uncovered = covered !== undefined && "why" in covered ? `; the reviews of the crossed surfaces do not stand for it: ${covered.why}` : "";
      reasons.push(`${name}: ${gate}: ${status}${judged.why !== undefined ? ` (${judged.why}${uncovered})` : ""}`);
    }
    input.out(`${gate}\t${status}\t${l?.receipt.verdict ?? "-"}`);
    if (gateName === REVIEW_DISPATCH.gate && status !== "pass" && door?.door === "one-way") {
      // Only a review the code has moved past is dispatched: none yet, or one recorded at an older commit.
      // One at this head (BLOCKING, no report), or naming no commit, goes back to a builder, never to a
      // second review on the same code (no verdict shopping).
      const a = l?.receipt.artifact;
      const namedCommit = a?._tag === "git" && a.commit !== undefined;
      const past = l === undefined ? undefined : await speaksFor(l.receipt);
      const moved = l === undefined || (namedCommit && past?.moved === true && movedPast(l.receipt, past));
      if (moved) dispatch = true;
      else if (l !== undefined && !namedCommit) reasons.push(`${name}: ${gate} names no commit, so it is not re-dispatched here: re-record it over the PR head (a git artifact)`);
      // `no-report` and `wrong-surface` name their own fix (record the report at this head): there are no findings to build.
      // `stale-head` here is a bar the base changed since: its own reason says to take the base first.
      else if (!["no-report", "wrong-surface", "stale-head"].includes(status)) reasons.push(`${name}: ${gate} covers this head's code: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
    }
    if (gateName === LINEAR_REVIEW_DISPATCH.gate && status !== "pass" && door?.door === "one-way") {
      // As for adversarial-review: only a review the code has moved past (or one recorded for another PR)
      // is dispatched, so a run is never bought twice for one PR head. One at this PR and head goes back to a builder.
      const lr = l === undefined ? null : linearReviewHead(l.receipt);
      const moved =
        l === undefined ||
        (lr !== null && ((input.pr !== undefined && lr.pr !== input.pr) || movedPast(l.receipt, await commitBoundToHead(g, top, lr.headSha, head))));
      if (moved) dispatchLinear = true;
      else if (l !== undefined && lr === null) reasons.push(`${name}: ${gate} names no 'pr: <N> @ <sha>' line, so it is not re-dispatched here: re-record it with 'eris gate linear-review'`);
      else if (l !== undefined && input.pr === undefined) {
        if (status !== "stale-head") reasons.push(`${name}: ${gate} requires --pr <N> to verify PR-number binding (receipt names PR #${lr!.pr}); re-run with --pr <N>`);
      } else reasons.push(`${name}: ${gate} was recorded at this head: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
    }
    if (status === "pass" && !barUsed.some((b) => b.gate === gate)) barUsed.push({ gate, id: l?.id, receipt: l?.receipt });
    if (status === "pass" && judged.carried !== undefined) {
      const { from, commit } = judged.carried;
      input.out(`@carried\t${gate}\t${name}\t${from.id ?? "-"}\t${commit.slice(0, 12)}`);
      if (!barUsed.some((b) => b.gate === gate && b.id === from.id)) barUsed.push({ gate, id: from.id, receipt: from.receipt });
    }
    if (status === "pass" && owned !== undefined) {
      input.out(`@covered\t${gate}\t${name}\t${owned.owners.join(",")}`);
      for (const { from } of owned.carried) if (!barUsed.some((b) => b.gate === gate && b.id === from.id)) barUsed.push({ gate, id: from.id, receipt: from.receipt });
    }
  };

  for (const name of names) {
    const surface = fromBase.find((s) => s.name === name);
    const files = (surface ?? fromHead.find((s) => s.name === name))!.matched_files.length;
    input.out(`@surface\t${name}\t${files}`);
    if (surface === undefined) {
      // A surface the PR adds sets no bar yet; a two-way merge owes it nothing.
      if (!twoWay) reasons.push(`${name}: not on the base registry yet (a surface the PR adds unlocks after it merges)`);
      continue;
    }
    const { ledgerListing, ledgerReceipts, locked } = await readLock(name, surface.ledger);
    if (locked) continue;
    if (twoWay) continue;
    const bar = barOf(surface);
    if (bar.unlisted) reasons.push(`${name}: one_way_unlock.${input.action} is not listed, so ${input.action} stays human-signed`);
    for (const gate of bar.gates) await judgeGate(name, surface, gate);

    if (surface.ledger === undefined || ledgerReceipts === undefined) {
      input.out(`@baseline\tno-ledger\t${name}`);
      input.out(`@budget\t-\t${name}`);
      auditFailed = true;
      reasons.push(`${name}: no ledger issue in the registry holds its audit-surfaces baseline`);
      continue;
    }
    const ledger = surface.ledger;
    const audit = latestByGate(ledger, ledgerReceipts).get(AUDIT_GATE);
    const ttl = surface.audit_ttl ?? DEFAULT_AUDIT_TTL;
    const ledgerDecoded = audit === undefined ? undefined : listingReceiptsWithAt(ledgerReceipts, ledger);
    const judged =
      audit === undefined || ledgerDecoded === undefined
        ? undefined
        : await statusOf(
            judgeOn(ledger, { repo: expectedRepo }, undefined, {
              issueReceipts: ledgerDecoded.receipts,
              receiptAt: ledgerDecoded.receiptAt,
              mandateActive: ledgerListing?.mandateActive,
              proseCutoverAt: ledgerListing?.proseCutoverAt,
            }),
            audit,
            read,
          );
    const auditMs = audit === undefined ? null : parseTimestampMs(audit.at);
    const age = auditMs === null ? Infinity : input.now.getTime() - auditMs;
    const baseline = audit === undefined ? "missing" : judged?.status !== "pass" ? "failing" : isAuditStale(age, ttl) ? "stale" : "fresh";
    input.out(`@baseline\t${baseline}\t${name}`);
    if (baseline !== "fresh") {
      auditFailed = true;
      reasons.push(`${name}: audit-surfaces baseline on ${ledger} is ${baseline}${baseline === "stale" ? ` (older than audit_ttl ${ttl})` : ""}`);
    }
    if (audit === undefined) {
      input.out(`@budget\t-\t${name}`);
      continue;
    }
    const budget = surface.change_budget ?? DEFAULT_CHANGE_BUDGET;
    // This head's own announcement holds a budget slot only if its earliest match ranks within `budget` by store order.
    const ownMatches = await matchingAnnouncements(ledgerReceipts, UNLOCKED_GATES[input.action], input.issue, ledger, head, g, top, audit.at);
    const own = ownMatches.length;
    const slot = own > 0 ? budgetSlotStatus(ledger, ledgerReceipts, audit.at, budget, ownMatches) : undefined;
    const spent = slot?.spent ?? countUnlocked(ledger, ledgerReceipts, audit.at);
    input.out(`@budget\t${spent}/${budget}\t${name}`);
    crossed.push({ name, ledger, budget, baselineAt: audit.at });
    if (own === 0) {
      if (!(spent < budget)) {
        auditFailed = true;
        reasons.push(`${name}: change budget exhausted (${spent} of ${budget} unlocked actions since the baseline on ${ledger})`);
      }
    } else if (!slot!.withinBudget) {
      auditFailed = true;
      const rankNote = slot!.rank !== undefined ? `, ranked #${slot!.rank} by store order` : "";
      reasons.push(`${name}: change budget exhausted (${spent} of ${budget} unlocked actions since the baseline on ${ledger}${rankNote})`);
    }
    if (input.announce === undefined) {
      input.out(`@announce\t${own > 0 ? "present" : "missing"}\t${name}`);
      if (own === 0) {
        announceMissing = true;
        reasons.push(
          `${name}: no ${UNLOCKED_GATES[input.action]} announcement for head ${head.slice(0, 12)} on ${ledger}: the merging actor runs '${announceCommand(input)}' at this head (it spends the budget and re-reads the lock)`,
        );
      }
    }
  }

  // A surface crossed only through a door it links always checks its lock (even on a two-way merge),
  // and on a one-way merge owes its bar (`judgeGate`, `coveredReview`); its baseline and budget
  // stay with changes to its own paths.
  if (reachOnly.length > 0 && baseRegistry !== null) {
    const asBar = (name: string) => {
      const spec = baseRegistry.surfaces[name]!;
      return { name, class_taxonomy: vocabularyPath(name, spec), ...(spec.one_way_unlock !== undefined ? { one_way_unlock: spec.one_way_unlock } : {}) };
    };
    for (const name of reachOnly) {
      if (!Object.hasOwn(baseRegistry.surfaces, name)) continue;
      const { locked } = await readLock(name, baseRegistry.surfaces[name]!.ledger);
      if (locked) continue;
      if (twoWay) continue;
      const via = [
        ...new Set([
          ...doorFacts.reached.filter((r) => r.surface === name).map((r) => r.door),
          ...doorFacts.changed.filter((id) => linked.get(id) === name),
        ]),
      ].sort();
      const surface = asBar(name);
      const bar = barOf(surface);
      if (bar.unlisted) reasons.push(`${name}: reached through ${via.join(", ")}; one_way_unlock.${input.action} is not listed, so ${input.action} stays human-signed`);
      for (const gate of bar.gates) await judgeGate(name, surface, gate);
    }
  }

  // Evaluate matching `gates.yaml` (`gates-policy@2`) receipt rules on merge, independent of
  // `.claude/surfaces.yml` two-way doors so missing/blocking required receipts never read `not-needed`.
  const hasHeadBoundBlocking = async (gateName: string): Promise<boolean> => {
    for (const h of gateHistory(input.issue, gateName, listing.receipts)) {
      if (h.receipt.verdict !== "BLOCKING") continue;
      if (gateName === LINEAR_REVIEW_DISPATCH.gate) {
        const lr = linearReviewHead(h.receipt);
        if (lr === null) return true;
        const moved = (input.pr !== undefined && lr.pr !== input.pr) || movedPast(h.receipt, await commitBoundToHead(g, top, lr.headSha, head));
        if (!moved) return true;
      } else {
        const a = h.receipt.artifact;
        const namedCommit = a._tag === "git" && a.commit !== undefined;
        if (!namedCommit) return true;
        const past = await speaksFor(h.receipt);
        if (!(past.moved === true && movedPast(h.receipt, past))) return true;
      }
    }
    return false;
  };
  const judgePolicyGate = async (rule: MatchedGatesPolicyRule, matchedLabel: string, req: GatesPolicyReceiptReq) => {
    const [gateName, qualifier] = splitGate(req.gate);
    const l = latest.get(gateName);
    const qualEffort = (GATE_REVIEW_EFFORTS as readonly string[]).includes(qualifier ?? "") ? (qualifier as GateReviewEffort) : undefined;
    const effort = req.effort ?? qualEffort;
    const requiredSurfaces = rule.surfaces.length > 0 ? rule.surfaces : rule.surface !== undefined ? [rule.surface] : [];
    const policyJudge = (requiredEffort?: GateReviewEffort) =>
      statusOf(judgeOn(input.issue, atHead, requiredEffort, { overrideReviewSkills: true, reviewSkills: policyReviewSkills }), l, read);
    let status: string;
    let why: string | undefined;
    if (l === undefined) {
      status = "missing";
    } else if (EXTERNAL_REVIEW_GATES.has(gateName)) {
      if (qualifier !== undefined && qualifier !== CLEAN_QUALIFIER) {
        status = "unjudged";
        why = `the :${qualifier} qualifier is not one eris judges on the external ${gateName} gate (only :${CLEAN_QUALIFIER}), so it never unlocks`;
      } else {
        const j = await policyJudge(undefined);
        status = j.status;
        why = j.why;
        if (status === "pass" && qualifier === CLEAN_QUALIFIER && l.receipt.verdict !== "PASS") {
          status = "not-clean";
          why = `the latest receipt is ${l.receipt.verdict}, not PASS; re-run it clean and record PASS`;
        }
      }
    } else if (isReviewGate(gateName) || effort !== undefined) {
      if (requiredSurfaces.length > 0) {
        let firstFail: { status: string; why: string | undefined } | undefined;
        const failWhys: string[] = [];
        for (const surf of requiredSurfaces) {
          const j = await judgeBarGate(
            surf,
            gateName,
            qualifier,
            l,
            (requiredEffort) => policyJudge(requiredEffort ?? req.effort),
            async () => ({ why: `no earlier review carries across commits for gates.yaml rule ${rule.id}`, unnamed: true }),
          );
          if (j.status !== "pass") {
            firstFail ??= { status: j.status, why: j.why };
            if (j.why !== undefined) failWhys.push(j.why);
          }
        }
        if (firstFail !== undefined) {
          status = firstFail.status;
          why = failWhys.length > 0 ? failWhys.join("; ") : firstFail.why;
        } else {
          status = "pass";
          why = undefined;
        }
      } else if (qualifier !== undefined && qualEffort === undefined && qualifier !== CLEAN_QUALIFIER) {
        status = "unjudged";
        why = `the :${qualifier} qualifier is not one eris judges (${[...GATE_REVIEW_EFFORTS, CLEAN_QUALIFIER].join(", ")}), so it never unlocks`;
      } else {
        const j = await policyJudge(effort);
        status = j.status;
        why = j.why;
        if (status === "pass") {
          const reports = l.receipt.evidence.filter(isGateReviewReportEvidence);
          if (reports.length === 0) {
            status = "no-report";
            why = `the receipt carries no review-report@1; record ${gateName} with a review-report@1${effort !== undefined ? ` at effort ${effort} or above` : ""}`;
          } else if (qualifier === CLEAN_QUALIFIER && l.receipt.verdict !== "PASS") {
            status = "not-clean";
            why = `the latest receipt is ${l.receipt.verdict}, not PASS; re-run it clean and record PASS`;
          }
        }
      }
    } else if (qualifier !== undefined && qualifier !== CLEAN_QUALIFIER) {
      status = "unjudged";
      why = `the :${qualifier} qualifier is not one eris judges (${[...GATE_REVIEW_EFFORTS, CLEAN_QUALIFIER].join(", ")}), so it never unlocks`;
    } else {
      const j = await policyJudge(undefined);
      status = j.status;
      why = j.why;
      if (status === "pass" && qualifier === CLEAN_QUALIFIER && l.receipt.verdict !== "PASS") {
        status = "not-clean";
        why = `the latest receipt is ${l.receipt.verdict}, not PASS; re-run it clean and record PASS`;
      }
    }

    let passed = false;
    if (status === "skipped" && l !== undefined) {
      if (!req.allow_skipped) {
        why = "SKIPPED is not allowed (allow_skipped: false)";
      } else {
        const b = EXTERNAL_REVIEW_GATES.has(gateName) ? await externalBoundToHead(g, top, gateName, l.receipt, head, input.pr) : await speaksFor(l.receipt);
        if (!b.bound) {
          status = "stale-head";
          why = b.why;
        } else if (req.require_human_grant) {
          const r = l.receipt;
          const humanSkip =
            r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined
              ? hasValidSkipMandateStamp(r, input.issue) && r.mandate.id === r.mandate.root_id
              : listing.mandateActive !== true && !isAtOrAfterCutover(l.at, listing.proseCutoverAt) && isHumanGrant(r.authorized);
          if (humanSkip) passed = true;
          else why = "require_human_grant is true: SKIPPED receipt lacks a direct human grant or passkey mandate";
        } else {
          passed = true;
        }
      }
    } else if (status === "pass" && l !== undefined) {
      const b = EXTERNAL_REVIEW_GATES.has(gateName) ? await externalBoundToHead(g, top, gateName, l.receipt, head, input.pr) : await speaksFor(l.receipt);
      if (!b.bound) {
        status = "stale-head";
        why = b.why;
      } else if (req.require_human_grant) {
        const grantGap = humanGrantGap(l, "pass", {
          issue: input.issue,
          expectedScope: doorSignoffScope(gateName, input.issue),
          proseCutoverAt: listing.proseCutoverAt,
          requireMandate: listing.mandateActive === true,
        });
        if (grantGap !== null) {
          status = grantGap;
          why = grantGap;
        } else {
          passed = true;
        }
      } else {
        passed = true;
      }
    }

    input.out(`${req.gate}\t${status}\t${l?.receipt.verdict ?? "-"}`);
    if (!passed) {
      barGateFailed = true;
      const source = `${GATES_POLICY_FILE} rule ${rule.id} (${matchedLabel})`;
      reasons.push(`${source}: ${req.gate}: ${status}${why !== undefined ? ` (${why})` : ""}`);
      if (gateName === REVIEW_DISPATCH.gate) {
        if (l === undefined) {
          dispatch = true;
        } else if (l.receipt.verdict === "SKIPPED") {
          if (await hasHeadBoundBlocking(gateName)) {
            reasons.push(`${source}: ${req.gate} has a prior BLOCKING receipt covering this head's code: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
          } else {
            dispatch = true;
          }
        } else {
          const a = l.receipt.artifact;
          const namedCommit = a._tag === "git" && a.commit !== undefined;
          const past = await speaksFor(l.receipt);
          const moved = namedCommit && past.moved === true && movedPast(l.receipt, past);
          if (moved) {
            if (await hasHeadBoundBlocking(gateName)) {
              reasons.push(`${source}: ${req.gate} has a prior BLOCKING receipt covering this head's code: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
            } else {
              dispatch = true;
            }
          } else if (!namedCommit) reasons.push(`${source}: ${req.gate} names no commit, so it is not re-dispatched here: re-record it over the PR head (a git artifact)`);
          else if (!["no-report", "wrong-surface", "stale-head"].includes(status)) {
            reasons.push(`${source}: ${req.gate} covers this head's code: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
          }
        }
      }
      if (gateName === LINEAR_REVIEW_DISPATCH.gate) {
        if (l === undefined) {
          dispatchLinear = true;
        } else if (l.receipt.verdict === "SKIPPED") {
          if (await hasHeadBoundBlocking(gateName)) {
            reasons.push(`${source}: ${req.gate} has a prior BLOCKING receipt recorded at this head: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
          } else {
            dispatchLinear = true;
          }
        } else {
          const lr = linearReviewHead(l.receipt);
          const moved = lr !== null && ((input.pr !== undefined && lr.pr !== input.pr) || movedPast(l.receipt, await commitBoundToHead(g, top, lr.headSha, head)));
          if (moved) {
            if (await hasHeadBoundBlocking(gateName)) {
              reasons.push(`${source}: ${req.gate} has a prior BLOCKING receipt recorded at this head: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
            } else {
              dispatchLinear = true;
            }
          } else if (lr === null) reasons.push(`${source}: ${req.gate} names no 'pr: <N> @ <sha>' line, so it is not re-dispatched here: re-record it with 'eris gate linear-review'`);
          else if (input.pr === undefined) {
            if (status !== "stale-head") reasons.push(`${source}: ${req.gate} requires --pr <N> to verify PR-number binding (receipt names PR #${lr.pr}); re-run with --pr <N>`);
          } else {
            reasons.push(`${source}: ${req.gate} was recorded at this head: fix its findings in a builder pass at a new head; it is not re-dispatched here`);
          }
        }
      }
    } else if (!barUsed.some((b) => b.gate === req.gate)) {
      barUsed.push({ gate: req.gate, id: l?.id, receipt: l?.receipt });
    }
  };

  for (const rule of policyMatches) {
    const matchedLabel = policyRuleLabel(rule);
    input.out(`@policy-rule\t${rule.id}\t${matchedLabel}`);
    for (const req of rule.receipts) await judgePolicyGate(rule, matchedLabel, req);
  }
  if (policyDeleted) {
    reasons.push(`${GATES_POLICY_FILE} was deleted in this diff; deleting gates.yaml stays human-signed`);
  } else if (policyGoverned.length > 0) {
    reasons.push(`${GATES_POLICY_FILE} governance file changed (${policyGoverned.map(shownPolicyPath).join(", ")}); stays human-signed`);
  }

  // Fail closed if a one-way door with a bar somehow resolved zero crossed surfaces and no governance reason.
  if (!twoWay && hasBar && crossings.length === 0 && !governanceHuman && reasons.length === 0) {
    reasons.push(`one-way ${input.action} has no resolvable surface bar, so ${input.action} stays human-signed`);
  }

  // A surface whose governance config or vocabulary changed must also pass its lock check even when no path in it crossed.
  if (!(governanceOnlyTighter && never === null) && governedSurfaces.size > 0 && baseRegistry !== null) {
    for (const name of [...governedSurfaces].sort()) {
      if (names.includes(name) || reachOnly.includes(name)) continue;
      await readLock(name, baseRegistry.surfaces[name]?.ledger);
    }
  }

  if (twoWay && policyMatches.length === 0 && policyGoverned.length === 0 && !policyDeleted && never === null && reasons.length === 0) {
    input.out(`@unlock\tnot-needed\t${input.action}`);
    return "not-needed";
  }
  if ((!twoWay || policyMatches.length > 0 || policyGoverned.length > 0) && never === null && reasons.length === 0) {
    const needsAnnounce = !twoWay && hasBar && input.announce !== undefined;
    if (!needsAnnounce) {
      input.out(`@unlock\tunlocked\t${input.action}`);
      return "unlocked";
    }
    const lockSurfaces: LockCheckSurface[] = [];
    if (baseRegistry !== null) {
      const seenLock = new Set(crossed.map((s) => `${s.name}\0${s.ledger}`));
      for (const name of [...reachOnly, ...[...governedSurfaces].sort()]) {
        if (!Object.hasOwn(baseRegistry.surfaces, name)) continue;
        const ledger = baseRegistry.surfaces[name]?.ledger;
        if (ledger === undefined) continue;
        const key = `${name}\0${ledger}`;
        if (seenLock.has(key)) continue;
        seenLock.add(key);
        lockSurfaces.push({ name, ledger });
      }
    }
    const announced = await announceUnlocked({
      ep: input.ep,
      action: input.action,
      issue: input.issue,
      head,
      surfaces: crossed,
      lockSurfaces,
      bar: barUsed,
      posture: `${posture?.slug ?? "-"}@${posture === undefined ? "-" : (policyHash(posture) ?? "-")}`,
      registryFile: join(top, input.registry),
      actor: input.announce.actor,
      actorInfo: input.announce.actorInfo,
      cwd: input.cwd,
      top,
      g,
      now: input.now,
      readRetry: input.readRetry,
      writeRetry: input.announce.writeRetry,
      receiptLink: input.announce.receiptLink,
      notice: { raise: input.announce.raiseAsk, paused: effectiveAsk(posture?.policy).mode === "paused" },
      out: input.out,
      warn: input.warn,
    });
    if (announced.kind === "recorded") {
      input.out(`@unlock\tunlocked\t${input.action}`);
      return "unlocked";
    }
    const recordedNote = announced.partial === true ? "announcement aborted after recording earlier surface(s)" : "nothing was recorded";
    if (announced.kind === "locked") {
      lockedSurface = true;
      for (const n of announced.names) reasons.push(`${n}: locked while the announcement was being recorded; ${recordedNote}`);
    } else {
      auditFailed = true;
      for (const s of announced.surfaces) {
        const rankNote = s.rank !== undefined ? `, ranked #${s.rank} by store order` : "";
        reasons.push(
          `${s.name}: change budget exhausted while the announcement was being recorded (${s.spent} of ${s.budget} unlocked actions since the baseline on ${s.ledger}${rankNote}); ${recordedNote}`,
        );
      }
    }
  }

  const signoff = latest.get(DOOR_SIGNOFF);
  const signed = signoff === undefined ? undefined : await statusOf(judgeOn(input.issue, atHead), signoff, read);
  const grant = humanGrantGap(signoff, signed?.status ?? "missing", {
    issue: input.issue,
    expectedScope: doorSignoffScope(input.action, input.issue),
    proseCutoverAt: listing.proseCutoverAt,
    requireMandate: listing.mandateActive === true,
  });
  let held: { readonly status: string; readonly why?: string | undefined } = { status: grant ?? "pass", ...(grant === null ? {} : { why: signed?.why }) };
  if (grant === null && signoff !== undefined) {
    const b = await speaksFor(signoff.receipt);
    if (!b.bound) held = { status: "stale-head", why: b.why };
    else if (!carriesLine(signoff.receipt, `door: ${input.action}`)) held = { status: "wrong-action", why: `it does not sign ${input.action} (no 'door: ${input.action}' evidence line)` };
  }
  if (signoff !== undefined) input.out(`${DOOR_SIGNOFF}\t${held.status}\t${signoff.receipt.verdict}`);
  if (held.status === "pass" && signoff !== undefined) {
    // A hard rule yields only to a sign-off that names it, and the override is said out loud.
    const rule = never === null || input.action === "merge" ? undefined : HARD_RULE_IDS[input.action];
    if (rule !== undefined && !carriesLine(signoff.receipt, `hard-rule: ${rule}`)) {
      reasons.push(`door-signoff does not name the hard rule it overrides (no 'hard-rule: ${rule}' evidence line)`);
    } else {
      if (rule !== undefined) {
        input.warn(`WARN door-signoff overrides hard rule ${rule}: ${never}`);
        input.out(`@hard-rule\toverridden\t${rule}`);
      }
      input.out(`@unlock\thuman-signed\t${input.action}`);
      return "human-signed";
    }
  }
  if (signoff !== undefined && held.status !== "pass") reasons.push(`${DOOR_SIGNOFF}: ${held.status === "wrong-action" ? held.why : `${held.status}${held.why !== undefined ? ` (${held.why})` : ""}`}`);
  if (dispatch) input.out(`@dispatch\t${REVIEW_DISPATCH.gate}\t${reviewDispatch(input.issue, await mainClone(g, top))}`);
  if (dispatchLinear) input.out(`@dispatch\t${LINEAR_REVIEW_DISPATCH.gate}\t${linearReviewDispatch(input.issue, input.pr)}`);
  input.out(`@unlock\t${never !== null ? "never" : "human"}\t${input.action}`);
  const all = [...(never !== null ? [never] : []), ...(doorWhy !== undefined ? [doorWhy] : []), ...reasons];
  const cutover = proseCutoverState({
    mandateActive: listing.mandateActive,
    proseCutoverAt: listing.proseCutoverAt,
    serverTime: listing.serverTime,
    receiptCreatedAt: listing.receipts.map((r) => r.createdAt),
    now: input.now,
  });
  const mandateRequired = cutover.active || held.status === "prose-grant-retired";
  const hardRuleId = never !== null && input.action !== "merge" ? HARD_RULE_IDS[input.action] : undefined;
  const closeSteps: string[] = [];
  if (barGateFailed) closeSteps.push("record the failing bar gate(s) on the PR head (a @dispatch row is the command that launches it)");
  if (auditFailed) closeSteps.push("re-run the surface audit and record audit-surfaces on the ledger");
  if (announceMissing) closeSteps.push(`run '${announceCommand(input)}' at this head`);
  if (unlockNotOn) closeSteps.push("set signoff.unlock: on in the org's hosted posture and re-run the job");
  if (lockedSurface) closeSteps.push("lift the surface lock with 'eris surface unlock <surface>'");
  if (governanceHuman) {
    closeSteps.push(
      mandateRequired
        ? `cover wider monotone rows with a head-bound mandate-stamped surface-widen receipt (scope ${doorSignoffScope(SURFACE_WIDEN, input.issue) ?? `sr:us:mandate:door:signoff?door=${SURFACE_WIDEN}&work_ref=linear:${input.issue}`}) or revert non-tighter governance edits`
        : "cover wider monotone rows with a head-bound human surface-widen receipt or revert non-tighter governance edits",
    );
  }
  if (twoWayHuman) closeSteps.push("switch the org's hosted posture off signoff.two-way: human or have a human sign off");
  const fixLines: string[] = mandateRequired
    ? (() => {
        const cmds = doorSignoffMandateCommands({
          gate: DOOR_SIGNOFF,
          issue: input.issue,
          door: input.action,
          verdict: "PASS",
          artifact: "<committed-note-on-pr-branch>",
          hardRule: hardRuleId,
        });
        return [
          "A human signs at the PR head with a direct-root passkey mandate (the note or plan must be committed and pushed on the PR branch; prose --authorized grants are retired):",
          `  ${cmds.requestCmd}`,
          `  ${cmds.recordCmd}`,
        ];
      })()
    : [
        `A human signs at the PR head (the note or plan must be committed and pushed on the PR branch): 'eris gate record door-signoff --issue ${input.issue} --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: ${input.action}"${hardRuleId !== undefined ? ` --evidence "hard-rule: ${hardRuleId}"` : ""} --authorized "<name> asked: <request>"'.`,
      ];
  if (doorFix !== undefined) fixLines.push(doorFix);
  if (closeSteps.length > 0) fixLines.push(`Or close each reason: ${closeSteps.join("; ")}.`);
  return precondition(
    "gate-unlock-human",
    `${input.action} on ${input.issue} needs a human sign-off: ${all.join("; ")}`,
    fixLines.join("\n"),
  );
}
