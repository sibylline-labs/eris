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
import { type DoctrinePolicy, type DoctrineRead, type GatesPolicyFile, type GateActor, type GateReceipt, type GatesEndpoint, type RetryOpts, type UClass } from "../../packages/gates-contract/src/index";
import { type CommitBound, type Git } from "./git";
import type { ChangeImpact, ChangeImpactRequest, GateDefaults, GateReviews, ReceiptLink } from "./index";
import { linkedDoors, registryAt } from "./landing";
import { UNLOCKED_GATES, type UnlockAction } from "./ledger";
import { SURFACE_WIDEN } from "./mandate";
import { type Signoff } from "./monotone";
import { type MatchedSurface } from "./registry";
export { linkedDoors, registryAt, SURFACE_WIDEN, UNLOCKED_GATES, type UnlockAction };
/** Every bar holds posture-check: the diff itself passed the surface posture gate. */
export declare const ALWAYS_UNLOCK_GATES: readonly ["posture-check"];
/** The gate an audit-surfaces baseline is recorded under, on the surface's ledger issue. */
export declare const AUDIT_GATE = "audit-surfaces";
/** An effect kind with any of these segments destroys data, so it never unlocks. */
export declare const DATA_DESTROYING: readonly ["drop", "delete", "truncate", "destroy", "purge", "wipe"];
/** The id a sign-off names to override the hard rule on `action` (`hard-rule: <id>`). */
export declare const HARD_RULE_IDS: {
    readonly deploy: "foreign-deploy";
    readonly effect: "data-destroying-effect";
};
/** The qualifier that requires a strict `PASS`: an `AMENDED` pass is not clean. */
export declare const CLEAN_QUALIFIER = "clean";
/** The gate whose receipt names the change's door (`door: one-way (+1 -0 ~1)`). */
export declare const DEFINE_FUTURE = "define-future";
/** The review loop a one-way merge dispatches when its bar lacks it. */
export declare const REVIEW_DISPATCH: {
    readonly gate: "adversarial-review";
    readonly loop: "adversarial-review";
    readonly runtime: "opencode";
    readonly pool: "neon";
};
/** The external Linear Review a one-way merge dispatches when its bar holds `linear-review` without a passing head-bound receipt. */
export declare const LINEAR_REVIEW_DISPATCH: {
    readonly gate: "linear-review";
};
/** The `eris gate linear-review` command a missing Linear Review on a one-way merge dispatches; `<N>` when the PR is not known. */
export declare function linearReviewDispatch(issue: string, pr: number | undefined): string;
export interface MergeDoor {
    readonly door: "one-way" | "two-way";
    /** What decided it: `define-future`, `define-future <status>`, `understand-scope (one-way-door)`, `understand-scope <status>`, `rung <R> (<class>)` or `unclassified`. */
    readonly source: string;
}
/**
 * The door of a merge. Every signal can only close it, so it reads two-way only when all say
 * two-way.
 */
export declare function mergeDoor(input: {
    readonly defineFuture: {
        readonly receipt: GateReceipt;
        readonly status: string;
        readonly bytes?: Uint8Array | undefined;
    } | undefined;
    /** Every define-future receipt on the issue, with the bytes it was recorded over (null: none verifies; a skip records none). */
    readonly defineFutures?: ReadonlyArray<{
        readonly receipt: GateReceipt;
        readonly bytes: Uint8Array | null;
    }> | undefined;
    /** Latest understand-scope receipt on the issue, its verified status, and its verified artifact bytes (null: unverified). */
    readonly understandScope?: {
        readonly receipt: GateReceipt;
        readonly status: string;
        readonly bytes?: Uint8Array | null | undefined;
    } | undefined;
    /** Every understand-scope receipt on the issue, with its recorded bytes (null: none verifies; a skip records none) and whether any evidence digest failed. */
    readonly understandScopes?: ReadonlyArray<{
        readonly receipt: GateReceipt;
        readonly bytes: Uint8Array | null;
        readonly badDigest?: boolean | undefined;
    }> | undefined;
    readonly classed: ReadonlyArray<GateReceipt>;
    /** Pre-resolved head-bound effective class (when supplied, overrides `effectiveClass(classed)`). */
    readonly effectiveUClass?: {
        readonly cls: UClass | undefined;
        readonly stale?: boolean | undefined;
    } | undefined;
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
}): MergeDoor;
/**
 * A define-future door line that names a one-way door: labelled `one-way`, or any of whose counts,
 * wherever they sit on the line (`(+1 -1 ~0)`, `(+1 −1 ~0)`, `(edges +3 -1 ~0, nodes +0 -0 ~0)`),
 * shows a removal or a change, whatever its label (`-`, `−` (U+2212), or `~` above 0).
 */
export declare function oneWayDoorLine(line: string): boolean;
/** The `eris loop launch` command a missing review on a one-way merge dispatches; `cwd` is shell-quoted. */
export declare function reviewDispatch(issue: string, cwd: string): string;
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
    readonly doctrine: {
        readonly file: string;
        readonly read: DoctrineRead | null;
    };
    /** Distribution review-report judging (`gatePlugin({ reviews })`); absent fails closed as `blocking`. */
    readonly reviews?: GateReviews | undefined;
    /** The build's door reader (`GateDefaults.changeImpact`), read on a merge when the registry links doors. */
    readonly changeImpact?: ((req: ChangeImpactRequest) => Promise<ChangeImpact | null>) | undefined;
    readonly now: Date;
    /** The 429 policy of the receipt reads. */
    readonly readRetry: RetryOpts;
    /** Set (`--announce`): an `unlocked` decision records its `unlocked-<action>` receipts. */
    readonly announce?: {
        readonly actor: string;
        readonly actorInfo?: GateActor | undefined;
        readonly writeRetry: RetryOpts;
        readonly receiptLink?: ReceiptLink | null | undefined;
        /** The build's asks client (`GateDefaults.raiseAsk`). */
        readonly raiseAsk?: GateDefaults["raiseAsk"];
    } | undefined;
    readonly out: (line: string) => void;
    readonly warn: (line: string) => void;
}
export type Decision = "unlocked" | "human-signed" | "not-needed";
/**
 * The bar's gates for one surface and action, and whether the surface does not list the action at all.
 * `review` is what the posture's review funnel asks for; stricter or unknown qualifiers are unioned rather than shadowed.
 */
export declare function unlockBar(surface: Pick<MatchedSurface, "name" | "one_way_unlock">, action: UnlockAction, raise: Readonly<Record<string, Partial<Record<UnlockAction, ReadonlyArray<string>>>>> | undefined, review?: ReadonlyArray<string>): {
    readonly gates: readonly string[];
    readonly unlisted: boolean;
};
/** Printable ASCII only (`0x20..0x7E`): refuses control chars, invisible Unicode, Variation Selectors, combining marks, non-ASCII whitespace, and homoglyphs so tokens can never be hidden, split, or fused. */
export declare const PRINTABLE_ASCII: RegExp;
/** The hard rule that keeps this action with a human whatever the evidence, or null. */
export declare function hardRule(action: UnlockAction, facts: {
    readonly target?: string | undefined;
    readonly effectKind?: string | undefined;
    readonly origin: string | null;
}): string | null;
/** `30d` / `720h` in milliseconds, or `NaN` when `ttl` does not match `AUDIT_TTL` or exceeds safe integer precision. */
export declare function ttlMs(ttl: string): number;
/**
 * The repo's `gates.yaml` committed at `rev`, decoded strictly as `gates-policy@2`; null only when `rev` has no such entry.
 * Symlinks, gitlinks, non-regular entries, oversized files, and invalid policies fail closed (`gate-policy-invalid`); git failures stop (`gate-unlock-unresolved`).
 */
export declare function gatesPolicyAt(g: Git, top: string, rev: string, label: string): Promise<GatesPolicyFile | null>;
/**
 * Refuse (`gate-policy-invalid`) when any `gates.yaml` `surfaces.*.class_taxonomy` path or any of its
 * ancestor directories is a symlink or gitlink in `rev`.
 */
export declare function assertRegularGatesPolicyTree(g: Git, top: string, rev: string, label: string, policy: GatesPolicyFile | null): Promise<void>;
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
export declare function readLinkedDoors(linked: ReadonlyMap<string, string>, read: UnlockInput["changeImpact"], req: ChangeImpactRequest, registry: string): Promise<{
    readonly reached: Reached[];
    readonly changed: string[];
    readonly added: string[];
}>;
/**
 * The event's head sha, resolved, when it is the checkout's HEAD or the PR parent of the merge commit
 * CI checks out: `HEAD^2` of a two-parent merge whose first parent is the base tip and whose tree is
 * git's clean merge of the two. Any other sha refuses, so the bar is never judged at a head that is not
 * the one checked out.
 */
export declare function verifiedHeadSha(g: Git, top: string, headSha: string, checkout: string, tip: string, pr?: number): Promise<string>;
/** The `eris gate check --unlock <action> ... --announce` command carrying the original check's required and non-default arguments. */
export declare function announceCommand(input: Pick<UnlockInput, "issue" | "action" | "base" | "repo" | "headSha" | "pr" | "registry" | "registryExplicit" | "target" | "effectKind">): string;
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
export declare function defineFutureBoundToPr(g: Git, top: string, receipt: Pick<GateReceipt, "artifact" | "evidence">, head: string, fork: string, expectedRepo: string, headBranch?: string): Promise<CommitBound>;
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
export declare function understandScopeBound(g: Git, top: string, receipt: Pick<GateReceipt, "artifact" | "evidence">, head: string, fork: string, expectedRepo: string, headBranch?: string): Promise<CommitBound>;
/** Whether `receipt` carries a text evidence line exactly `line`. */
export declare const carriesLine: (receipt: GateReceipt, line: string) => boolean;
/** Head binding target for `humanSignoff` / `gateHumanSignoff`: requires a git artifact bound to `headSha` (relative to `base`). */
export interface HumanSignoffHead {
    readonly headSha: string;
    readonly base: string;
    readonly repo?: string | undefined;
}
/** The issue's latest receipt for `gate` and, when it is a passing human-granted receipt bound to `head` (or checkout `HEAD` when omitted), its artifact bytes. */
export declare function humanSignoff(input: Pick<UnlockInput, "ep" | "g" | "cwd" | "readRetry" | "reviews"> & {
    readonly head?: HumanSignoffHead | undefined;
}, issue: string, gate: string): Promise<Signoff>;
export declare function checkUnlock(input: UnlockInput): Promise<Decision>;
