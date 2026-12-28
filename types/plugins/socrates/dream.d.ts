/**
 * dream.ts — `eris socrates dream`, loaded only when `eris socrates dream` dispatches (./submit.ts
 * routes the group).
 *
 * Asks the endpoint to audit the org's Canon docs and propose entries to retire, demote or fold, waits
 * for the run to finish and prints the proposals. Nothing here or on the server edits Canon: with
 * `--apply` each proposal is filed as a review sub-issue, and a person marking it Done changes the doc.
 *
 * Invariants:
 *   - Every write needs `--apply`. Without it a run files nothing and a reset only counts.
 *   - The request is the contract's parse; the reply is read only through `SocratesDreamResponse`
 *     (./client.ts owns the exchange). One POST starts a run; the waiting is GETs, which start nothing.
 *   - A run that failed, or has not finished when the wait ends, is exit 1: nothing it was asked to
 *     file is reported as filed.
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the request.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const DREAM_USAGE = "Usage: eris socrates dream [--team <key|id>] [--dry-run | --apply]\n       eris socrates dream --run <id>\n       eris socrates dream --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply]\n\nAudit the org's Canon docs and propose entries to retire (the rule no longer\napplies), demote (it belongs to one team or project) or fold (an entry and its\namendments become one entry). Only an org admin may run it.\n\nThe default is a dry run: it prints the proposals and files nothing. --apply\nfiles each one as a sub-issue of today's review Epic. Canon changes only when a\nperson marks a sub-issue Done; one marked Canceled is withheld from later runs\nuntil its cooldown passes. A run can take a few minutes; this command waits, and\nprints the run's id on stderr.\n\n--output json prints {run_id, status, dry_run, proposals: [{action, entry,\nentry_hash, doc, to?, title, statement, reason, evidence, dormant,\ncandidate_id?}], suppressed: [{action, entry, entry_hash, cooldown_until}],\ntombstones_cleared?, contract_version}.\n\n  --team <key|id>      audit that Linear team's Canon only\n  --dry-run            propose and file nothing (the default)\n  --apply              file the proposals, or with --reset-tombstones clear\n  --run <id>           wait for and print a run already started\n  --reset-tombstones   forget rejected proposals; without --apply, count them\n  --hash <8hex>        with --reset-tombstones: only the entry with this hash\n\nSign in first with 'eris login'.\n";
export declare function runDream(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
