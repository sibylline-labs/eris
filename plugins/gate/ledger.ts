/**
 * ledger.ts — what the unlock decision reads and writes off a surface's ledger issue (`ledger:` in
 * the registry): whether the surface is locked, how much of its change budget is spent, which heads
 * an `unlocked-<action>` announcement names, and `announceUnlocked` for `--unlock <action> --announce`.
 *
 * A lock is a `surface-lock` receipt on the ledger, and the latest one decides. It reads fail-closed:
 * the lock reader never judges the receipt's artifact, only an `AMENDED` receipt carrying a human grant
 * lifts it, and a payload that names the gate and ledger but does not decode is a lock nothing lifts.
 *
 * Announcements are idempotent two ways: a passing receipt since the ledger's baseline already
 * carrying an `issue:`/`head:` line for this head (or a head bound to it) is skipped, and the comment
 * id is derived from `(ledger, action, head, baseline)` via a name-based v5 UUID so two concurrent
 * announces collapse at the store's replay rule instead of both spending the budget.
 */

import { createHash } from "node:crypto";
import {
  decodeListedReceipt,
  decodePayload,
  GATE_RECEIPT_SCHEMA_V3,
  type GateActor,
  type GateReceipt,
  type GatesEndpoint,
  hasValidSurfaceUnlockStamp,
  isAtOrAfterCutover,
  isGateReviewReportEvidence,
  isHumanGrant,
  type ListedReceipt,
  listReceipts,
  parseTimestampNs,
  type ReceiptListingRead,
  type RetryOpts,
  retryRateLimited,
  type UNLOCK_ACTIONS,
} from "eris/gates-contract";
import { assertValidListing, precondition, stop, unwrap } from "./failure";
import { commitBoundToHead, type Git, revParse } from "./git";
import type { ReceiptLink } from "./index";
import { type NoticeSink, raiseOnce } from "./notice";
import { recordGate } from "./record";

/** The gate a lock or its lift is recorded under, on the surface's ledger. */
export const SURFACE_LOCK_GATE = "surface-lock";

export type UnlockAction = (typeof UNLOCK_ACTIONS)[number];

/** The receipts an unlocked action records on the ledger; each one spends the change budget. */
export const UNLOCKED_GATES: Readonly<Record<UnlockAction, string>> = {
  merge: "unlocked-merge",
  deploy: "unlocked-deploy",
  effect: "unlocked-effect",
};

export interface LockState {
  readonly locked: boolean;
  /** The store's timestamp of the deciding receipt; absent when the surface was never locked. */
  readonly at?: string | undefined;
  readonly actor?: string | undefined;
  readonly reason?: string | undefined;
}

export interface LockStateOptions {
  /** The surface name being checked (required to verify a v3 `surface:unlock` `MandateStamp`). */
  readonly surface?: string | undefined;
  /** The org's prose cutover instant (`prose_cutover_at` from the ledger listing): at or after it, un-stamped prose fails closed (stays locked). */
  readonly proseCutoverAt?: string | undefined;
  /** Require a matching direct-root v3 `surface:unlock` `MandateStamp` regardless of `proseCutoverAt`. */
  readonly requireMandate?: boolean | undefined;
  /** Require a direct human passkey root (`id === root_id`) on a v3 `surface:unlock` stamp (default: `true`). */
  readonly directRootOnly?: boolean | undefined;
}

/** A `surface-lock` receipt on `ledger`, and whether it lifts the lock; undefined for any other record. */
function lockReceiptOf(
  ledger: string,
  c: ListedReceipt,
  opts?: LockStateOptions,
): { readonly lifted: boolean; readonly actor?: string; readonly reason?: string } | undefined {
  const parsed = decodePayload(c.version, c.payload);
  if (parsed.kind === "receipt") {
    const r = parsed.receipt;
    if (r.issue !== ledger || r.gate !== SURFACE_LOCK_GATE) return undefined;
    const said = r.evidence.find((e) => e.kind === "text" && "content" in e);
    const reason = said !== undefined && "content" in said ? said.content.replace(/^(locked|lifted) \S+: /, "") : undefined;
    let lifted = false;
    if (r.verdict === "AMENDED") {
      if (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
        lifted =
          opts?.surface !== undefined &&
          hasValidSurfaceUnlockStamp(r, opts.surface, ledger, { directRootOnly: opts.directRootOnly ?? true });
      } else if (opts?.requireMandate !== true && !isAtOrAfterCutover(c.createdAt, opts?.proseCutoverAt)) {
        lifted = isHumanGrant(r.authorized);
      }
    }
    return { lifted, actor: r.actor, ...(reason !== undefined ? { reason } : {}) };
  }
  const raw = c.payload as { readonly gate?: unknown; readonly issue?: unknown } | null;
  return typeof raw === "object" && raw !== null && raw.gate === SURFACE_LOCK_GATE && raw.issue === ledger ? { lifted: false } : undefined;
}

/** Whether `ledger`'s surface is locked: its latest `surface-lock` receipt by the store's UTC epoch ns; none is open; unparseable timestamps fail closed as locked. */
export function lockState(ledger: string, receipts: ReadonlyArray<ListedReceipt>, opts?: LockStateOptions): LockState {
  let latest: { readonly at: string; readonly ns: bigint; readonly lifted: boolean; readonly actor?: string; readonly reason?: string } | undefined;
  for (const c of receipts) {
    const seen = lockReceiptOf(ledger, c, opts);
    if (seen === undefined) continue;
    const ns = parseTimestampNs(c.createdAt);
    if (ns === null) return { locked: true, at: c.createdAt, actor: seen.actor, reason: seen.reason ?? "unparseable surface-lock timestamp" };
    // A tie on the store's timestamp reads locked: fail closed on the one order the store does not fix.
    if (latest === undefined || ns > latest.ns || (ns === latest.ns && latest.lifted)) latest = { at: c.createdAt, ns, ...seen };
  }
  if (latest === undefined) return { locked: false };
  return { locked: !latest.lifted, at: latest.at, actor: latest.actor, reason: latest.reason };
}

/** Fail closed (`gate-contract-mismatch`, exit 3) on an open machine-managed surface ledger with invalid receipt markers or undecodable rows. */
export function assertOpenLedgerIntegrity(
  ledger: string,
  surface: string,
  listing: ReceiptListingRead,
  action: "open" | "digest" | "unlock" = "open",
): void {
  const verb =
    action === "digest"
      ? `report surface ${surface} as open`
      : action === "unlock"
        ? `unlock surface ${surface}`
        : `treat surface ${surface} as open`;
  const fixVerb =
    action === "digest"
      ? `trusting the digest for ${surface}`
      : action === "unlock"
        ? `unlocking surface ${surface}`
        : `lifting or checking surface ${surface}`;
  assertValidListing(ledger, listing.invalid, verb, fixVerb);
  for (const row of listing.receipts) unwrap(decodeListedReceipt(row, ledger));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `Nov-09` (this year) or `Nov-09-2025`, the form a human reads a date in. */
export function monDd(iso: string, now: Date): string {
  const d = new Date(iso);
  const day = `${MONTHS[d.getUTCMonth()]}-${String(d.getUTCDate()).padStart(2, "0")}`;
  return d.getUTCFullYear() === now.getUTCFullYear() ? day : `${day}-${d.getUTCFullYear()}`;
}

/** `unlocked-<action>` receipts on the ledger created after `since` (unparseable timestamps and undecodable `unlocked-*` rows fail closed by counting). */
function spendingReceipts(ledger: string, receipts: ReadonlyArray<ListedReceipt>, since: string): ListedReceipt[] {
  const spending = new Set(Object.values(UNLOCKED_GATES));
  const sinceNs = parseTimestampNs(since);
  return receipts.filter((c) => {
    const parsed = decodePayload(c.version, c.payload);
    if (parsed.kind === "receipt") {
      if (parsed.receipt.issue !== ledger || !spending.has(parsed.receipt.gate)) return false;
    } else {
      const raw = c.payload as { readonly gate?: unknown; readonly issue?: unknown } | null;
      if (typeof raw !== "object" || raw === null || raw.issue !== ledger || typeof raw.gate !== "string" || !spending.has(raw.gate)) return false;
    }
    if (sinceNs === null) return true;
    const cNs = parseTimestampNs(c.createdAt);
    return cNs === null || cNs > sinceNs;
  });
}

/** `unlocked-<action>` receipts on the ledger created after the baseline: the budget spent (unparseable timestamps and undecodable `unlocked-*` rows fail closed by counting). */
export function countUnlocked(ledger: string, receipts: ReadonlyArray<ListedReceipt>, since: string): number {
  return spendingReceipts(ledger, receipts, since).length;
}

export interface BudgetSlotResult {
  readonly spent: number;
  readonly withinBudget: boolean;
  /** 1-based deterministic rank of the earliest matching own receipt by store `(createdAt ns, comment_id)` order, when present and timestamped. */
  readonly rank?: number | undefined;
}

/**
 * Deterministic store-order budget ranking for `ownReceipts` among all post-baseline `unlocked-*`
 * spending receipts on `ledger`: orders by store `createdAt` UTC epoch ns ascending, tie-breaking
 * by code-point `comment_id` ascending. Fails closed (`withinBudget: false`) when `budget <= 0`,
 * `since` is unparseable, `ownReceipts` is empty or undated, or an unparseable-timestamp row or
 * duplicate `(createdAt, comment_id)` tie pushes the best own slot past `budget`.
 */
export function budgetSlotStatus(
  ledger: string,
  receipts: ReadonlyArray<ListedReceipt>,
  since: string,
  budget: number,
  ownReceipts: ReadonlyArray<ListedReceipt>,
): BudgetSlotResult {
  const spending = spendingReceipts(ledger, receipts, since);
  const spent = spending.length;
  if (!Number.isSafeInteger(budget) || budget <= 0 || parseTimestampNs(since) === null || ownReceipts.length === 0) {
    return { spent, withinBudget: false };
  }
  const spendingSet = new Set(spending);
  let bestRank: number | undefined;
  for (const mine of ownReceipts) {
    if (!spendingSet.has(mine)) continue;
    const mineNs = parseTimestampNs(mine.createdAt);
    if (mineNs === null) continue;
    let ahead = 0;
    for (const r of spending) {
      if (r === mine) continue;
      const rNs = parseTimestampNs(r.createdAt);
      // Unparseable timestamps and duplicate (createdAt, id) ties sort ahead so they consume slots fail-closed.
      if (rNs === null || rNs < mineNs || (rNs === mineNs && r.id <= mine.id)) ahead++;
    }
    const rank = ahead + 1;
    if (bestRank === undefined || rank < bestRank) bestRank = rank;
  }
  if (bestRank === undefined) return { spent, withinBudget: false };
  return { spent, withinBudget: bestRank <= budget, rank: bestRank };
}

/** A head an announcement names binds only as a full 40-hex sha (case-insensitive, normalized to lowercase): a ref, short sha or `HEAD` would bind every later head. */
const FULL_SHA = /^[0-9a-f]{40}$/i;

/**
 * The distinct lowercase full-sha heads a passing `gate` receipt on `ledger` names for `issue` (its
 * `issue: <KEY> head: <sha>` lines). A receipt that also names another issue's head is no one's spend.
 */
function headsOf(c: ListedReceipt, gate: string, issue: string, ledger: string): string[] {
  const parsed = decodePayload(c.version, c.payload);
  if (parsed.kind !== "receipt" || parsed.receipt.gate !== gate || parsed.receipt.issue !== ledger || parsed.receipt.verdict !== "PASS") return [];
  const lines = parsed.receipt.evidence.flatMap((e) => ("content" in e ? e.content.split("\n").filter((l) => l.startsWith("issue: ")) : []));
  const prefix = `issue: ${issue} head: `;
  if (lines.some((l) => !l.startsWith(prefix))) return [];
  return [
    ...new Set(
      lines
        .map((l) => l.slice(prefix.length))
        .filter((h) => FULL_SHA.test(h))
        .map((h) => h.toLowerCase()),
    ),
  ];
}

const carries = (c: ListedReceipt, gate: string, issue: string, ledger: string, head: string): boolean => headsOf(c, gate, issue, ledger).includes(head.toLowerCase());

const afterInstant = (createdAt: string, sinceNs: bigint | null): boolean => {
  if (sinceNs === null) return false;
  const cNs = parseTimestampNs(createdAt);
  return cNs !== null && cNs > sinceNs;
};

/** `issue`'s `unlocked-<action>` announcements on `ledger` created after `since`, one entry of heads per receipt. */
export function announcedHeads(receipts: ReadonlyArray<ListedReceipt>, ledger: string, action: UnlockAction, issue: string, since: string): string[][] {
  const sinceNs = parseTimestampNs(since);
  return receipts.flatMap((c) => {
    if (!afterInstant(c.createdAt, sinceNs)) return [];
    const heads = headsOf(c, UNLOCKED_GATES[action], issue, ledger);
    return heads.length > 0 ? [heads] : [];
  });
}

/** A name-based (v5) UUID: the same `name` always yields the same comment id. */
export function commentIdFor(name: string): string {
  const ns = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
  const h = createHash("sha1").update(ns).update(name).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export interface AnnouncedSurface {
  readonly name: string;
  readonly ledger: string;
  readonly budget: number;
  /** The store's timestamp of the ledger's `audit-surfaces` baseline: the budget counts from it. */
  readonly baselineAt: string;
}

/** A surface whose kill-switch lock must be re-read during announcement without spending its budget (e.g. `reachOnly` or `governedSurfaces`). */
export interface LockCheckSurface {
  readonly name: string;
  readonly ledger: string;
}

export interface AnnounceInput {
  readonly ep: GatesEndpoint;
  readonly action: UnlockAction;
  readonly issue: string;
  readonly head: string;
  readonly surfaces: ReadonlyArray<AnnouncedSurface>;
  /** Additional surfaces with ledgers (e.g. reach-only or governed surfaces) whose locks must be re-read before writing and before returning `recorded`, without spending their budget. */
  readonly lockSurfaces?: ReadonlyArray<LockCheckSurface> | undefined;
  /** Every bar gate that passed, with the latest receipt that passed it, and each earlier review it carried. */
  readonly bar: ReadonlyArray<{ readonly gate: string; readonly id: string | undefined; readonly receipt: GateReceipt | undefined }>;
  readonly posture: string;
  /** The PR's registry, the artifact every announcement binds. */
  readonly registryFile: string;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  readonly cwd: string;
  /** The repo root, where an earlier announcement's head is checked for binding to `head`. */
  readonly top: string;
  readonly g: Git;
  readonly now: Date;
  readonly readRetry: RetryOpts;
  readonly writeRetry: RetryOpts;
  readonly receiptLink?: ReceiptLink | null | undefined;
  /** Where the announcement is also raised as an ask; absent raises none. */
  readonly notice?: Omit<NoticeSink, "ep"> | undefined;
  readonly out: (line: string) => void;
  readonly warn: (line: string) => void;
}

export interface BudgetExhaustedSurface {
  readonly name: string;
  readonly ledger: string;
  readonly spent: number;
  readonly budget: number;
  /** 1-based deterministic store-order rank when an own announcement exists past `budget`. */
  readonly rank?: number | undefined;
}

export type Announced =
  | { readonly kind: "recorded" }
  | { readonly kind: "locked"; readonly names: ReadonlyArray<string>; readonly partial?: true | undefined }
  | { readonly kind: "budget-exhausted"; readonly surfaces: ReadonlyArray<BudgetExhaustedSurface>; readonly partial?: true | undefined };

/** The effort and skill@sha of the first review-report on the bar's receipts, or `-`. */
function reportLine(bar: AnnounceInput["bar"]): string {
  for (const b of bar) {
    const e = b.receipt?.evidence.find(isGateReviewReportEvidence);
    if (e !== undefined) return `report: effort=${e.report.effort} skill=${e.report.reviewer.skill.name}@${e.report.reviewer.skill.harness_sha.slice(0, 12)}`;
  }
  return "report: -";
}

/** All passing `gate` receipts in `existing` created after `since` that announce `issue` at `head` or a head bound to it. */
export async function matchingAnnouncements(
  existing: ReadonlyArray<ListedReceipt>,
  gate: string,
  issue: string,
  ledger: string,
  head: string,
  g: Git,
  top: string,
  since: string | undefined,
): Promise<ListedReceipt[]> {
  const target = head.toLowerCase();
  const sinceNs = since === undefined ? undefined : parseTimestampNs(since);
  const matches: ListedReceipt[] = [];
  for (const c of existing) {
    if (sinceNs !== undefined && !afterInstant(c.createdAt, sinceNs)) continue;
    for (const h of headsOf(c, gate, issue, ledger)) {
      if (h === target || (await commitBoundToHead(g, top, h, target)).bound) {
        matches.push(c);
        break;
      }
    }
  }
  return matches;
}

/**
 * Records the announcement of an unlocked action. Re-reads each distinct ledger (including any
 * additional `lockSurfaces` such as reach-only or governed surfaces with ledgers) before writing:
 * a lock recorded since the decision was read turns it into `locked`, undecodable structured rows
 * or `invalid > 0` broken receipt markers on open ledgers fail closed (`gate-contract-mismatch`),
 * and a change budget exhausted on any unannounced surface (or an already-recorded announcement
 * ranked past `budget`) turns it into `budget-exhausted` before anything is written. After each
 * ledger write the cached listing is refreshed so surfaces sharing a ledger never act on stale
 * data, concurrent budget overshoots fail closed deterministically by store `(createdAt, id)`
 * order so at most `budget` writers receive `recorded`, and all surface locks and budget slots are
 * re-verified after writes before returning `recorded`.
 */
export async function announceUnlocked(input: AnnounceInput): Promise<Announced> {
  const gate = UNLOCKED_GATES[input.action];
  const head = input.head.toLowerCase();
  if (!FULL_SHA.test(head)) {
    return precondition(
      "gate-unlock-unresolved",
      `head ${input.head.replace(/\s+/g, " ").trim() || "(blank)"} is not a full 40-hex commit sha: refusing to record an unreadable unlock announcement`,
      'Pass the PR head\'s full sha: --head-sha "$(git rev-parse HEAD)".',
    );
  }
  const readIssue = async (issue: string): Promise<ReceiptListingRead> => unwrap(await retryRateLimited(() => listReceipts(input.ep, issue), input.readRetry));
  const validateOpenLedger = (surface: string, ledger: string, listing: ReceiptListingRead): boolean => {
    if (lockState(ledger, listing.receipts, { surface, proseCutoverAt: listing.proseCutoverAt, requireMandate: listing.mandateActive === true }).locked) return false;
    assertOpenLedgerIntegrity(ledger, surface, listing, "unlock");
    return true;
  };

  const extraLocks: LockCheckSurface[] = [];
  const seenLock = new Set(input.surfaces.map((s) => `${s.name}\0${s.ledger}`));
  for (const ls of input.lockSurfaces ?? []) {
    const key = `${ls.name}\0${ls.ledger}`;
    if (seenLock.has(key)) continue;
    seenLock.add(key);
    extraLocks.push(ls);
  }
  const allLocks: LockCheckSurface[] = [...input.surfaces.map((s) => ({ name: s.name, ledger: s.ledger })), ...extraLocks];

  const listings = new Map<string, ReceiptListingRead>();
  for (const s of allLocks) {
    if (!listings.has(s.ledger)) listings.set(s.ledger, await readIssue(s.ledger));
  }
  const locked = [
    ...new Set(
      allLocks
        .filter((s) => {
          const listing = listings.get(s.ledger);
          return (
            listing !== undefined &&
            lockState(s.ledger, listing.receipts, {
              surface: s.name,
              proseCutoverAt: listing.proseCutoverAt,
              requireMandate: listing.mandateActive === true,
            }).locked
          );
        })
        .map((s) => s.name),
    ),
  ];
  if (locked.length > 0) return { kind: "locked", names: locked };

  const checkedInitial = new Set<string>();
  for (const s of allLocks) {
    if (checkedInitial.has(s.ledger)) continue;
    checkedInitial.add(s.ledger);
    const listing = listings.get(s.ledger);
    if (listing !== undefined) assertOpenLedgerIntegrity(s.ledger, s.name, listing, "unlock");
  }

  const recheckAllLocks = async (targets: ReadonlyArray<LockCheckSurface> = allLocks): Promise<string[]> => {
    if (targets.length === 0) return [];
    const fresh = new Map<string, ReceiptListingRead>();
    const lockedNow: string[] = [];
    for (const ls of targets) {
      let listing = fresh.get(ls.ledger);
      if (listing === undefined) {
        listing = await readIssue(ls.ledger);
        fresh.set(ls.ledger, listing);
        listings.set(ls.ledger, listing);
      }
      if (
        lockState(ls.ledger, listing.receipts, {
          surface: ls.name,
          proseCutoverAt: listing.proseCutoverAt,
          requireMandate: listing.mandateActive === true,
        }).locked
      ) {
        lockedNow.push(ls.name);
      }
    }
    if (lockedNow.length > 0) return [...new Set(lockedNow)];
    const checkedFresh = new Set<string>();
    for (const ls of targets) {
      if (checkedFresh.has(ls.ledger)) continue;
      checkedFresh.add(ls.ledger);
      const listing = fresh.get(ls.ledger);
      if (listing !== undefined) assertOpenLedgerIntegrity(ls.ledger, ls.name, listing, "unlock");
    }
    return [];
  };

  const hasValidBudget = (s: AnnouncedSurface): boolean =>
    Number.isSafeInteger(s.budget) && s.budget > 0 && parseTimestampNs(s.baselineAt) !== null;

  const exhausted: BudgetExhaustedSurface[] = [];
  for (const s of input.surfaces) {
    const existing = listings.get(s.ledger)?.receipts ?? [];
    const ownMatches = await matchingAnnouncements(existing, gate, input.issue, s.ledger, head, input.g, input.top, s.baselineAt);
    if (ownMatches.length > 0) {
      const slot = budgetSlotStatus(s.ledger, existing, s.baselineAt, s.budget, ownMatches);
      if (!slot.withinBudget) {
        exhausted.push({ name: s.name, ledger: s.ledger, spent: slot.spent, budget: s.budget, ...(slot.rank !== undefined ? { rank: slot.rank } : {}) });
      }
      continue;
    }
    const spent = countUnlocked(s.ledger, existing, s.baselineAt);
    if (!hasValidBudget(s) || !(spent < s.budget)) exhausted.push({ name: s.name, ledger: s.ledger, spent, budget: s.budget });
  }
  if (exhausted.length > 0) return { kind: "budget-exhausted", surfaces: exhausted };

  const lines = (surface: string): string[] => [
    `unlocked one-way: ${input.action}`,
    `surface: ${surface}`,
    `issue: ${input.issue} head: ${head}`,
    ...input.bar.map((b) => `bar: ${b.gate}=${b.id ?? "-"}`),
    reportLine(input.bar),
    `doctrine: ${input.posture}`,
  ];
  // What the notice names: the receipts that announce this unlock, and the heads they announce it at.
  let wrote = false;
  const receipts = new Set<string>();
  const links: string[] = [];
  const noteAnnounced = (matches: ReadonlyArray<ListedReceipt>, ledger: string): void => {
    for (const c of matches) receipts.add(`${c.id} on ${ledger}`);
  };
  const writeRun = { ep: input.ep, g: input.g, cwd: input.cwd, now: input.now, retry: input.writeRetry };
  const record = async (issue: string, surface: string, existing: ReadonlyArray<ListedReceipt>, since?: string): Promise<"already" | "recorded" | "locked"> => {
    const matches = await matchingAnnouncements(existing, gate, input.issue, issue, head, input.g, input.top, since);
    if (matches.length > 0) {
      noteAnnounced(matches, issue);
      return "already";
    }
    try {
      const done = await recordGate(writeRun, {
        gate,
        issue,
        verdict: "PASS",
        artifact: input.registryFile,
        evidence: [{ kind: "text", content: lines(surface).join("\n") }],
        actor: input.actor,
        ...(input.actorInfo !== undefined ? { actorInfo: input.actorInfo } : {}),
        ...(input.receiptLink !== undefined ? { receiptLink: input.receiptLink } : {}),
        commentId: commentIdFor(`${issue}|${input.action}|${head}${since !== undefined ? `|${since}` : ""}`),
        allowReservedGate: true,
      });
      wrote = true;
      receipts.add(`${done.commentId} on ${issue}`);
      if (done.linkUrl !== undefined) links.push(done.linkUrl);
      return "recorded";
    } catch (err) {
      // A concurrent announce at this head took the comment id with another timestamp: the store refuses the second as a conflict.
      const now = await readIssue(issue);
      if (listings.has(issue)) listings.set(issue, now);
      if (since !== undefined) {
        if (!validateOpenLedger(surface, issue, now)) return "locked";
      } else {
        assertValidListing(issue, now.invalid, "verify unlock announcement on work issue fail-open", "running 'eris gate check --unlock --announce'");
      }
      const sinceNs = since === undefined ? undefined : parseTimestampNs(since);
      const raced = now.receipts.filter((c) => (sinceNs === undefined || afterInstant(c.createdAt, sinceNs)) && carries(c, gate, input.issue, issue, head));
      if (raced.length > 0) {
        noteAnnounced(raced, issue);
        return "already";
      }
      throw err;
    }
  };

  let recordedAny = false;
  let lastRefreshedLedger: string | undefined;
  for (const s of input.surfaces) {
    if (recordedAny && lastRefreshedLedger !== s.ledger) {
      listings.set(s.ledger, await readIssue(s.ledger));
      lastRefreshedLedger = s.ledger;
    }
    const current = listings.get(s.ledger);
    if (current === undefined || !validateOpenLedger(s.name, s.ledger, current)) {
      return { kind: "locked", names: [s.name], ...(recordedAny ? { partial: true as const } : {}) };
    }
    const ownBefore = await matchingAnnouncements(current.receipts, gate, input.issue, s.ledger, head, input.g, input.top, s.baselineAt);
    const already = ownBefore.length > 0;
    noteAnnounced(ownBefore, s.ledger);
    if (already) {
      const slotBefore = budgetSlotStatus(s.ledger, current.receipts, s.baselineAt, s.budget, ownBefore);
      if (!slotBefore.withinBudget) {
        return {
          kind: "budget-exhausted",
          surfaces: [{ name: s.name, ledger: s.ledger, spent: slotBefore.spent, budget: s.budget, ...(slotBefore.rank !== undefined ? { rank: slotBefore.rank } : {}) }],
          ...(recordedAny ? { partial: true as const } : {}),
        };
      }
    } else {
      const spentBefore = countUnlocked(s.ledger, current.receipts, s.baselineAt);
      if (!hasValidBudget(s) || !(spentBefore < s.budget)) {
        return {
          kind: "budget-exhausted",
          surfaces: [{ name: s.name, ledger: s.ledger, spent: spentBefore, budget: s.budget }],
          ...(recordedAny ? { partial: true as const } : {}),
        };
      }
    }
    const state = already ? "already" : await record(s.ledger, s.name, current.receipts, s.baselineAt);
    if (state === "locked") return { kind: "locked", names: [s.name], ...(recordedAny ? { partial: true as const } : {}) };
    input.out(`@announce\t${state}\t${s.name}`);
    if (state === "recorded") {
      recordedAny = true;
      const after = await readIssue(s.ledger);
      listings.set(s.ledger, after);
      lastRefreshedLedger = s.ledger;
      if (lockState(s.ledger, after.receipts, { surface: s.name, proseCutoverAt: after.proseCutoverAt, requireMandate: after.mandateActive === true }).locked) {
        return { kind: "locked", names: [s.name], partial: true as const };
      }
      assertOpenLedgerIntegrity(s.ledger, s.name, after, "unlock");
      const ownAfter = await matchingAnnouncements(after.receipts, gate, input.issue, s.ledger, head, input.g, input.top, s.baselineAt);
      const slot = budgetSlotStatus(s.ledger, after.receipts, s.baselineAt, s.budget, ownAfter);
      if (!slot.withinBudget) {
        input.warn(
          `WARN ${s.name}: change budget overshot (${slot.spent} of ${s.budget} unlocked actions since the baseline on ${s.ledger}${slot.rank !== undefined ? `, ranked #${slot.rank} by store order` : ", own announcement not verified within budget"}): failing closed`,
        );
        return {
          kind: "budget-exhausted",
          surfaces: [{ name: s.name, ledger: s.ledger, spent: slot.spent, budget: s.budget, ...(slot.rank !== undefined ? { rank: slot.rank } : {}) }],
          partial: true as const,
        };
      }
      if (slot.spent > s.budget) {
        input.warn(
          `WARN ${s.name}: change budget overshot (${slot.spent} of ${s.budget} unlocked actions since the baseline on ${s.ledger}): concurrent checks both read it as spare (this run holds slot #${slot.rank})`,
        );
      }
    } else if (!already) {
      const after = listings.get(s.ledger);
      if (after === undefined || !validateOpenLedger(s.name, s.ledger, after)) {
        return { kind: "locked", names: [s.name], ...(recordedAny ? { partial: true as const } : {}) };
      }
      const ownConflict = await matchingAnnouncements(after.receipts, gate, input.issue, s.ledger, head, input.g, input.top, s.baselineAt);
      const slotConflict = budgetSlotStatus(s.ledger, after.receipts, s.baselineAt, s.budget, ownConflict);
      if (!slotConflict.withinBudget) {
        return {
          kind: "budget-exhausted",
          surfaces: [{ name: s.name, ledger: s.ledger, spent: slotConflict.spent, budget: s.budget, ...(slotConflict.rank !== undefined ? { rank: slotConflict.rank } : {}) }],
          ...(recordedAny ? { partial: true as const } : {}),
        };
      }
    }
  }
  const recheckBudgets = async (): Promise<BudgetExhaustedSurface[]> => {
    const overshot: BudgetExhaustedSurface[] = [];
    for (const s of input.surfaces) {
      const currentListing = listings.get(s.ledger);
      if (currentListing === undefined) {
        overshot.push({ name: s.name, ledger: s.ledger, spent: 0, budget: s.budget });
        continue;
      }
      const own = await matchingAnnouncements(currentListing.receipts, gate, input.issue, s.ledger, head, input.g, input.top, s.baselineAt);
      const slot = budgetSlotStatus(s.ledger, currentListing.receipts, s.baselineAt, s.budget, own);
      if (!slot.withinBudget) {
        overshot.push({ name: s.name, ledger: s.ledger, spent: slot.spent, budget: s.budget, ...(slot.rank !== undefined ? { rank: slot.rank } : {}) });
      }
    }
    return overshot;
  };
  const allSurfaceNames = [...new Set(allLocks.map((s) => s.name))].join(",");
  const writesIssue = !allLocks.some((s) => s.ledger === input.issue);
  if (recordedAny && writesIssue && (extraLocks.length > 0 || input.surfaces.length > 1)) {
    const lockedBeforeIssue = await recheckAllLocks();
    if (lockedBeforeIssue.length > 0) return { kind: "locked", names: lockedBeforeIssue, partial: true as const };
    const overshotBeforeIssue = await recheckBudgets();
    if (overshotBeforeIssue.length > 0) return { kind: "budget-exhausted", surfaces: overshotBeforeIssue, partial: true as const };
  }
  let issueRecorded = false;
  if (writesIssue) {
    const existing = await readIssue(input.issue);
    assertValidListing(input.issue, existing.invalid, "announce unlock on work issue fail-open", "running 'eris gate check --unlock --announce'");
    const issueState = await record(input.issue, allSurfaceNames, existing.receipts);
    input.out(`@announce\t${issueState}\t${input.issue}`);
    if (issueState === "recorded") issueRecorded = true;
  }
  const refusedNow = async (): Promise<Announced | null> => {
    const partial = recordedAny || issueRecorded ? { partial: true as const } : {};
    const names = await recheckAllLocks();
    if (names.length > 0) return { kind: "locked", names, ...partial };
    const surfaces = await recheckBudgets();
    return surfaces.length > 0 ? { kind: "budget-exhausted", surfaces, ...partial } : null;
  };
  if (input.notice !== undefined) {
    const on = input.surfaces.map((s) => s.name).join(",") || allSurfaceNames || "no surface";
    const title = (at: string): string => `Unlocked one-way ${input.action} on ${on} (${input.issue} @ ${at.slice(0, 12)})`;
    // A run that wrote nothing is a retry: an ask an earlier retry titled with any head bound to this one stands.
    const stands = async (question: string): Promise<boolean> => {
      if (question.startsWith(title(head))) return true;
      const prefix = title("").slice(0, -1);
      if (wrote || !question.startsWith(prefix)) return false;
      const named = /^([0-9a-f]{12})\)/.exec(question.slice(prefix.length))?.[1];
      const full = named === undefined ? null : await revParse(input.g, named, input.top);
      return full !== null && (await commitBoundToHead(input.g, input.top, full, head)).bound;
    };
    let refused: Announced | null = null;
    const failed = await raiseOnce(
      { ...input.notice, ep: input.ep },
      {
        issue: input.issue,
        question: `${title(head)}: announced; nothing waits on an answer. Hold this ask to stop the issue's close.\nReceipts: ${[...receipts].sort().join(", ")}`,
        blocking: false,
        door: "two-way",
        options: [],
        links,
        headSha: head,
        actor: input.actor,
        actorInfo: input.actorInfo,
      },
      stands,
      async () => (refused = await refusedNow()) === null,
    );
    if (refused !== null) return refused;
    if (failed !== null) stop(failed);
  }
  return (await refusedNow()) ?? { kind: "recorded" };
}
