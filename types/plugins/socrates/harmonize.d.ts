/**
 * harmonize.ts — `eris socrates settings harmonize`, `eris socrates harmonize`,
 * and `eris socrates revert`, loaded lazily when dispatched from ./settings.ts
 * or ./submit.ts.
 *
 * Invariants:
 *   - `settings harmonize` with no edit flags is a read (`GET /v1/socrates/settings`);
 *     when an older server omits `harmonize`, text says so honestly and JSON prints
 *     `harmonize: null` rather than synthesising defaults.
 *   - `settings harmonize` with flags sends a strictly partial PUT patch: omitted
 *     flags stay absent so stored values remain untouched on the server.
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over outbound
 *     string arguments: a secret hit refuses locally (`socrates-secret-detected`).
 *   - Every request is validated through its Effect Schema before sending; every
 *     reply decodes through its route's `Schema.Union([Result, SocratesProblem])`
 *     via `./client.ts` (stripping any gateway envelope).
 *   - Server-supplied strings rendered to text stdout pass through `printable`.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
import { type SocratesHarmonizeSettings } from "./socrates-contract.v1.verbs";
export declare const SETTINGS_HARMONIZE_USAGE = "Usage: eris socrates settings harmonize [--auto on|off] [--veto-hours <n>]\n                                        [--source-comment on|off] [--exception-card on|off]\n                                        [--operator-ask on|off]\n\nShow the org's auto-harmonize and end-condition escalation settings, or change them\n(an org admin's). With no flag it reads the stored settings; with flags it sends a\npartial update so omitted settings keep their stored values.\n\n  --auto on|off             turn nightly exception-only auto-harmonize on or off\n  --veto-hours <n>          hours a review Epic waits before clean entries auto-apply (1-168)\n  --source-comment on|off   comment on the source issue on an end-condition rejection\n  --exception-card on|off   file a needs-input Exception sub-issue on an end-condition rejection\n  --operator-ask on|off     raise an Operator Ask on an end-condition rejection\n\n--output json prints {harmonize: {auto_harmonize, veto_window_hours,\nend_condition_escalation: {source_comment, exception_card, operator_ask}} | null,\ncontract_version}.\n\nSign in first with 'eris login'.\n";
export declare const HARMONIZE_USAGE = "Usage: eris socrates harmonize [--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>]\n                                [--timeout <seconds>]\n\nSweep open Socrates review Epics (or one named Epic), auto-applying clean single-project\ndecisions and carrying over exceptions. Only an org admin may run it.\n\n  --epic <id>               sweep only this review Epic (identifier or id, <= 128 chars)\n  --force                   apply clean entries immediately without waiting for the veto window\n  --filter-nfr-conflicts    dismiss compliance-only NFR conflict cards during the sweep\n  --limit <n>               maximum open Epics to scan in an org-wide sweep (1-50)\n  --timeout <seconds>       how long to wait for the sweep to answer (1-900, default 30)\n\n--output json prints {epics_scanned, epics_closed, zombie_epics_reconciled, auto_applied,\nhuman_applied, human_rejected, exceptions_carried, judgements_queued, nfr_checks_queued,\nentries: [{candidate_id, entry_id, issue_identifier, doc_url}], contract_version}.\n\nSign in first with 'eris login'.\n";
export declare const REVERT_USAGE = "Usage: eris socrates revert (--candidate <id> | --entry <id>) [--reason <text>]\n\nMove a previously applied living-doc entry to ## Superseded and post a revert receipt.\nOnly an org admin may run it. Repeating a revert on an already-reverted entry is a no-op\nand prints 'already reverted'.\n\n  --candidate <id>  the candidate id to revert\n  --entry <id>      the living-doc entry id to revert (pass --candidate if ambiguous)\n  --reason <text>   optional reason recorded on the superseded entry (<= 500 chars)\n\n--output json prints {candidate_id, entry_id, doc_id, doc_url, status, contract_version},\nwhere status is 'reverted' or 'already_reverted'.\n\nSign in first with 'eris login'.\n";
/** Render a `SocratesHarmonizeSettings` block in text format. */
export declare function renderHarmonizeSettings(h: SocratesHarmonizeSettings): string;
/** `eris socrates settings harmonize`: read from `GET /v1/socrates/settings`, or write partial patch to `PUT /v1/socrates/settings/harmonize`. */
export declare function runSettingsHarmonize(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
/** `eris socrates harmonize`: sweep open Epics (or one Epic) and auto-apply clean entries. */
export declare function runHarmonize(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
/** `eris socrates revert`: supersede a previously applied living-doc entry. */
export declare function runRevert(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
