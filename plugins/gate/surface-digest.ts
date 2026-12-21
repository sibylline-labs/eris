/**
 * surface-digest.ts — `eris surface digest`: the roll-up of unlocked one-way actions the TPM pulse
 * prints. One row per registry surface: the `unlocked-<action>` receipts on its ledger inside the
 * window, and whether it is locked.
 */

import {
  decodeListedReceipt,
  decodePayload,
  type GatesEndpoint,
  listReceipts,
  parseTimestampNs,
  type RetryOpts,
  retryRateLimited,
  type SurfacesFile,
  UNLOCK_ACTIONS,
} from "eris/gates-contract";
import { stop, unwrap, usage } from "./failure";
import { lockState, monDd, UNLOCKED_GATES, type UnlockAction } from "./ledger";

export interface DigestRow {
  readonly name: string;
  readonly ledger: string | undefined;
  readonly counts: Readonly<Record<UnlockAction, number>>;
  readonly lock: "locked" | "open" | "-";
}

export interface Digest {
  readonly rows: ReadonlyArray<DigestRow>;
  /** The one line the pulse prints. */
  readonly line: string;
}

/** The registry's surfaces against their ledgers, for receipts created at or after `now - sinceMs`. */
export async function surfaceDigest(ep: GatesEndpoint, retry: RetryOpts, registry: SurfacesFile, sinceMs: number, now: Date): Promise<Digest> {
  const from = Math.floor(now.getTime() - sinceMs);
  if (!Number.isFinite(from)) {
    return usage("surface digest: invalid window or reference time", "Pass a finite --since window (such as 24h or 7d).");
  }
  const fromNs = BigInt(from) * 1_000_000n;
  const rows: DigestRow[] = [];
  for (const [name, spec] of Object.entries(registry.surfaces).sort(([a], [b]) => a.localeCompare(b))) {
    const counts: Record<UnlockAction, number> = { merge: 0, deploy: 0, effect: 0 };
    if (spec.ledger === undefined) {
      rows.push({ name, ledger: undefined, counts, lock: "-" });
      continue;
    }
    const ledger = spec.ledger;
    const { receipts, invalid, proseCutoverAt } = unwrap(await retryRateLimited(() => listReceipts(ep, ledger), retry));
    const lock = lockState(ledger, receipts, { surface: name, proseCutoverAt });
    if (!lock.locked) {
      if (invalid > 0) {
        return stop({
          slug: "gate-contract-mismatch",
          what: `${ledger}: ${invalid} comment(s) carry a gate-receipt marker that does not decode; refusing to report surface ${name} as open`,
          fix: `Inspect the malformed gate-receipt comment(s) on ${ledger} before trusting the digest for ${name}.`,
          docs: "docs/ERRORS.md#gate-contract-mismatch",
          exit: 3,
        });
      }
      for (const c of receipts) {
        const decoded = unwrap(decodeListedReceipt(c, ledger));
        if (decoded.atNs < fromNs || decoded.receipt.issue !== ledger) continue;
        const action = UNLOCK_ACTIONS.find((a) => UNLOCKED_GATES[a] === decoded.receipt.gate);
        if (action !== undefined) counts[action] += 1;
      }
    } else {
      for (const c of receipts) {
        const cNs = parseTimestampNs(c.createdAt);
        if (cNs !== null && cNs < fromNs) continue;
        const parsed = decodePayload(c.version, c.payload);
        let gate: string | undefined;
        if (parsed.kind === "receipt") {
          if (parsed.receipt.issue === ledger) gate = parsed.receipt.gate;
        } else if (typeof c.payload === "object" && c.payload !== null && !Array.isArray(c.payload)) {
          const raw = c.payload as Record<string, unknown>;
          if (Object.hasOwn(raw, "issue") && raw.issue === ledger && Object.hasOwn(raw, "gate") && typeof raw.gate === "string") {
            gate = raw.gate;
          }
        }
        if (gate === undefined) continue;
        const action = UNLOCK_ACTIONS.find((a) => UNLOCKED_GATES[a] === gate);
        if (action !== undefined) counts[action] += 1;
      }
    }
    rows.push({ name, ledger, counts, lock: lock.locked ? "locked" : "open" });
  }
  const total = rows.reduce((n, r) => n + r.counts.merge + r.counts.deploy + r.counts.effect, 0);
  const by = (a: UnlockAction) => rows.reduce((n, r) => n + r.counts[a], 0);
  const split = UNLOCK_ACTIONS.filter((a) => by(a) > 0).map((a) => `${a} ${by(a)}`);
  const where = rows.filter((r) => r.counts.merge + r.counts.deploy + r.counts.effect > 0).map((r) => r.name);
  const locked = rows.filter((r) => r.lock === "locked").map((r) => r.name);
  const line =
    `unlocked one-way since ${monDd(new Date(from).toISOString(), now)}: ${total === 0 ? "none" : `${total} (${split.join(", ")}) on ${where.join(", ")}`}` +
    `; locked: ${locked.length === 0 ? "none" : locked.join(", ")}`;
  return { rows, line };
}
