/**
 * surface-lock.ts — the per-surface kill switch behind `eris surface lock | unlock`: a lock is a
 * `surface-lock` receipt on the surface's ledger issue (`ledger:` in the registry), recorded through the
 * gates client like any gate receipt, and `lockState` (ledger.ts) reads the latest one fail-closed.
 *
 * Locking is a human write (`--authorized`). Lifting a lock accepts a direct-root passkey mandate
 * (`--mandate <handle>`, stamped by the gateway as a v3 `surface:unlock` receipt) or, before the org's
 * prose cutover and when Mandate is inactive, a human `--authorized` grant: a `doctrine:` grant, or
 * neither, is refused before anything is read or sent.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type * as Redacted from "effect/Redacted";
import {
  type GateActor,
  isAtOrAfterCutover,
  isBlankGrant,
  isHumanGrant,
  listReceipts,
  type MandateHandle,
  retryRateLimited,
  SURFACE_UNLOCK_VERB,
  surfaceUnlockScope,
} from "eris/gates-contract";
import { shownWord } from "../../src/cli/plugin";
import { precondition, unwrap, usage } from "./failure";
import type { ReceiptLink } from "./index";
import { assertOpenLedgerIntegrity, lockState, SURFACE_LOCK_GATE } from "./ledger";
import { assertMandateSurfaceUnlockTarget } from "./mandate";
import { type EvidenceInput, recordGate, refuseSecretFlags, type WriteRun } from "./record";
import { issuesText, validateSurfacesYaml } from "./registry";

/** A surface of the registry at `registry` (relative to `cwd`) and the ledger that holds its lock, or a usage refusal. */
export function surfaceLedger(cwd: string, registry: string, name: string): { readonly file: string; readonly ledger: string } {
  const file = resolve(cwd, registry);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return usage(`--registry ${registry}: cannot read ${file}`, "Run from a checkout whose registry exists, or pass --registry <file>.");
  }
  const v = validateSurfacesYaml(text);
  if (!v.ok) return usage(`${registry}: ${issuesText(v.issues)}`, "Fix each violation the line names; the registry is strict about unknown keys.");
  const surface = Object.hasOwn(v.value.surfaces, name) ? v.value.surfaces[name] : undefined;
  if (surface === undefined) return usage(`${shownWord(name)}: not a surface in ${registry}`, `The registry names: ${Object.keys(v.value.surfaces).sort().join(", ")}.`);
  if (surface.ledger === undefined) {
    return usage(`${name}: has no ledger in ${registry}, so no action on it ever unlocks`, "A surface without a ledger is already human-signed; there is nothing to lock.");
  }
  return { file, ledger: surface.ledger };
}

/** Canonical `surface:unlock` scope for `name` when the registry names a ledger for it, else null. */
function tryUnlockScope(cwd: string, registry: string, name: string): string | null {
  let text: string;
  try {
    text = readFileSync(resolve(cwd, registry), "utf8");
  } catch {
    return null;
  }
  const v = validateSurfacesYaml(text);
  if (!v.ok) return null;
  const surface = Object.hasOwn(v.value.surfaces, name) ? v.value.surfaces[name] : undefined;
  if (surface?.ledger === undefined) return null;
  return surfaceUnlockScope(name, surface.ledger);
}

export interface SetLockInput {
  readonly name: string;
  readonly to: "locked" | "open";
  readonly reason: string;
  readonly authorized?: string | undefined;
  /** Validated, redacted passkey mandate handle for `surface:unlock` (`to: "open"` only); `--authorized` beside it rides as non-authoritative evidence context (omitting `receipt.authorized`). */
  readonly mandate?: Redacted.Redacted<MandateHandle> | undefined;
  readonly registry: string;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  readonly receiptLink?: ReceiptLink | null | undefined;
}

export type SetLock =
  | { readonly kind: "noop"; readonly ledger: string }
  | {
      readonly kind: "recorded";
      readonly ledger: string;
      readonly commentId: string;
      readonly recordSha256?: string | undefined;
      /** True when the lift was sent with a mandate handle and stamped by the store as v3. */
      readonly mandateStamped?: true | undefined;
      readonly linkUrl?: string | undefined;
      readonly linkMismatch?: true | undefined;
    };

/** Locks or lifts one surface. A surface already in the target state records nothing (`noop`). */
export async function setLock(run: WriteRun, input: SetLockInput): Promise<SetLock> {
  refuseSecretFlags({ "--authorized": input.authorized, "--reason": input.reason }, run.extraSecretRules);
  const hasMandate = input.mandate !== undefined;
  if (input.to === "locked" && hasMandate) {
    return precondition(
      "mandate-act-unsupported",
      "surface lock does not accept a mandate: only surface unlock carries a surface:unlock mandate",
      "Lock with a human --authorized grant ('Dan asked: <request>'), without --mandate.",
    );
  }
  let grant: string | undefined;
  let authorizedContext: string | undefined;
  if (hasMandate) {
    // Never carry `--authorized` in `receipt.authorized` beside `--mandate`: an older gateway that
    // ignores `mandate_handle` would store an unstamped v2 receipt whose prose `authorized` field
    // lifts the lock while the CLI reports `mandate-not-stamped`. Keep it as non-authoritative evidence.
    if (input.authorized !== undefined) {
      const trimmed = input.authorized.trim();
      if (isBlankGrant(trimmed)) return usage("--authorized is blank", "Name the grant: '<name> asked: <request>', or omit --authorized beside --mandate.");
      authorizedContext = trimmed;
    }
  } else {
    const trimmed = input.authorized?.trim() ?? "";
    if (!isHumanGrant(trimmed)) {
      if (input.to === "open") {
        const scope = tryUnlockScope(run.cwd, input.registry, input.name);
        const covering = scope !== null ? `scope ${scope}` : "surface:unlock";
        return precondition(
          "surface-lock-unauthorized",
          `surface unlock ${shownWord(input.name)}: ${isBlankGrant(trimmed) ? "no --mandate handle or --authorized grant" : `--authorized ${trimmed} is not a human grant`}`,
          `Lift a lock with a direct-root passkey mandate covering ${covering} (--mandate <handle>) or, before the org's prose cutover, a human grant (--authorized 'Dan asked: <request>'). A doctrine: grant never signs.`,
        );
      }
      return precondition(
        "surface-lock-unauthorized",
        `surface lock ${shownWord(input.name)}: ${isBlankGrant(trimmed) ? "no --authorized grant" : `--authorized ${trimmed} is not a human grant`}`,
        "A lock and its lift are human writes: --authorized 'Dan asked: <request>'. A doctrine: grant never signs.",
      );
    }
    grant = trimmed;
  }
  const reason = input.reason.trim();
  if (reason === "") return usage("--reason is blank", "Say why, in words the next reader can check.");
  const { file, ledger } = surfaceLedger(run.cwd, input.registry, input.name);
  if (hasMandate) assertMandateSurfaceUnlockTarget(input.actor, input.name, ledger);
  const listing = unwrap(await retryRateLimited(() => listReceipts(run.ep, ledger), run.retry));
  const state = lockState(ledger, listing.receipts, {
    surface: input.name,
    proseCutoverAt: listing.proseCutoverAt,
    requireMandate: listing.mandateActive === true,
  });
  // Locking is strictly tightening: never block the emergency kill switch (`to: "locked"`) on a corrupt non-lock row.
  // Lifting or confirming an open ledger (`to: "open"`) must fail closed on any undecodable row or invalid marker.
  if (input.to === "open") {
    assertOpenLedgerIntegrity(ledger, input.name, listing, "open");
  }
  if (state.locked === (input.to === "locked")) return { kind: "noop", ledger };
  if (input.to === "open" && !hasMandate) {
    const serverTimeMissing = listing.proseCutoverAt !== undefined && (listing.serverTime === undefined || listing.serverTime === "");
    const serverPastCutover =
      (listing.serverTime !== undefined && listing.serverTime !== "" && isAtOrAfterCutover(listing.serverTime, listing.proseCutoverAt)) ||
      listing.receipts.some((r) => isAtOrAfterCutover(r.createdAt, listing.proseCutoverAt));
    const clientTime = Number.isFinite(run.now.getTime()) ? run.now.toISOString() : "";
    const clientPastCutover = isAtOrAfterCutover(clientTime, listing.proseCutoverAt);
    if (listing.mandateActive === true || serverTimeMissing || serverPastCutover || clientPastCutover) {
      const why =
        listing.mandateActive === true
          ? `surface unlock ${input.name}: Mandate is active on this org; lifting a lock requires a direct-root v3 surface:unlock mandate stamp`
          : serverTimeMissing
            ? `surface unlock ${input.name}: cannot verify server time against prose_cutover_at ${listing.proseCutoverAt}; lifting a lock requires a direct-root v3 surface:unlock mandate stamp`
            : `surface unlock ${input.name}: prose surface-lock lifts retired at ${listing.proseCutoverAt} on this org; lifting a lock requires a direct-root v3 surface:unlock mandate stamp`;
      const scope = surfaceUnlockScope(input.name, ledger);
      const covering = scope !== null ? `scope ${scope}` : "surface:unlock";
      return precondition(
        "surface-lock-unauthorized",
        why,
        `Re-run with a direct-root passkey mandate covering ${covering}: eris surface unlock ${input.name} --mandate <handle>.`,
      );
    }
  }
  const evidence: EvidenceInput[] = [
    { kind: "text", content: `${input.to === "locked" ? "locked" : "lifted"} ${input.name}: ${reason}` },
    ...(authorizedContext !== undefined
      ? [{ kind: "text" as const, name: "authorized-context", content: `authorized context: ${authorizedContext.replace(/[\r\n\u2028\u2029]+/g, " ")}` }]
      : []),
  ];
  const recorded = await recordGate(run, {
    gate: SURFACE_LOCK_GATE,
    issue: ledger,
    verdict: input.to === "locked" ? "PASS" : "AMENDED",
    artifact: file,
    ...(grant !== undefined ? { authorized: grant } : {}),
    evidence,
    actor: input.actor,
    actorInfo: input.actorInfo,
    ...(input.mandate !== undefined ? { mandate: input.mandate, mandateVerb: SURFACE_UNLOCK_VERB } : {}),
    ...(input.receiptLink !== undefined ? { receiptLink: input.receiptLink } : {}),
  });
  return {
    kind: "recorded",
    ledger,
    commentId: recorded.commentId,
    ...(recorded.recordSha256 !== undefined ? { recordSha256: recorded.recordSha256 } : {}),
    ...(recorded.mandateStamped !== undefined ? { mandateStamped: recorded.mandateStamped } : {}),
    ...(recorded.linkUrl !== undefined ? { linkUrl: recorded.linkUrl } : {}),
    ...(recorded.linkMismatch !== undefined ? { linkMismatch: recorded.linkMismatch } : {}),
  };
}
