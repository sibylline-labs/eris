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

import { scanStrings } from "eris/outbound-scan";
import { readArgs, shownWord, type VerbContext } from "../../src/cli/plugin";
import { fail, postSocrates, printable, type SocratesDeps, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { SOCRATES_CONTRACT_VERSION, type SocratesProblem } from "./socrates-contract.v1";
import {
  HARMONIZE_LIMIT_MAX,
  HARMONIZE_VETO_HOURS_MAX,
  HARMONIZE_VETO_HOURS_MIN,
  SOCRATES_HARMONIZE_ROUTES,
  SOCRATES_ROUTES,
  SocratesHarmonizeRequest,
  SocratesHarmonizeResponse,
  type SocratesHarmonizeResult,
  type SocratesHarmonizeSettings,
  SocratesRevertRequest,
  SocratesRevertResponse,
  type SocratesRevertResult,
  SocratesSettingsHarmonizeRequest,
  SocratesSettingsHarmonizeResponse,
  SocratesSettingsResponse,
} from "./socrates-contract.v1.verbs";

const HARMONIZE_TIMEOUT_MAX_S = 900;

export const SETTINGS_HARMONIZE_USAGE = `Usage: eris socrates settings harmonize [--auto on|off] [--veto-hours <n>]
                                        [--source-comment on|off] [--exception-card on|off]
                                        [--operator-ask on|off]

Show the org's auto-harmonize and end-condition escalation settings, or change them
(an org admin's). With no flag it reads the stored settings; with flags it sends a
partial update so omitted settings keep their stored values.

  --auto on|off             turn nightly exception-only auto-harmonize on or off
  --veto-hours <n>          hours a review Epic waits before clean entries auto-apply (${HARMONIZE_VETO_HOURS_MIN}-${HARMONIZE_VETO_HOURS_MAX})
  --source-comment on|off   comment on the source issue on an end-condition rejection
  --exception-card on|off   file a needs-input Exception sub-issue on an end-condition rejection
  --operator-ask on|off     raise an Operator Ask on an end-condition rejection

--output json prints {harmonize: {auto_harmonize, veto_window_hours,
end_condition_escalation: {source_comment, exception_card, operator_ask}} | null,
contract_version}.

Sign in first with 'eris login'.
`;

export const HARMONIZE_USAGE = `Usage: eris socrates harmonize [--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>]
                                [--timeout <seconds>]

Sweep open Socrates review Epics (or one named Epic), auto-applying clean single-project
decisions and carrying over exceptions. Only an org admin may run it.

  --epic <id>               sweep only this review Epic (identifier or id, <= 128 chars)
  --force                   apply clean entries immediately without waiting for the veto window
  --filter-nfr-conflicts    dismiss compliance-only NFR conflict cards during the sweep
  --limit <n>               maximum open Epics to scan in an org-wide sweep (1-${HARMONIZE_LIMIT_MAX})
  --timeout <seconds>       how long to wait for the sweep to answer (1-${HARMONIZE_TIMEOUT_MAX_S}, default 30)

--output json prints {epics_scanned, epics_closed, zombie_epics_reconciled, auto_applied,
human_applied, human_rejected, exceptions_carried, judgements_queued, nfr_checks_queued,
entries: [{candidate_id, entry_id, issue_identifier, doc_url}], contract_version}.

Sign in first with 'eris login'.
`;

export const REVERT_USAGE = `Usage: eris socrates revert (--candidate <id> | --entry <id>) [--reason <text>]

Move a previously applied living-doc entry to ## Superseded and post a revert receipt.
Only an org admin may run it. Repeating a revert on an already-reverted entry is a no-op
and prints 'already reverted'.

  --candidate <id>  the candidate id to revert
  --entry <id>      the living-doc entry id to revert (pass --candidate if ambiguous)
  --reason <text>   optional reason recorded on the superseded entry (<= 500 chars)

--output json prints {candidate_id, entry_id, doc_id, doc_url, status, contract_version},
where status is 'reverted' or 'already_reverted'.

Sign in first with 'eris login'.
`;

const SETTINGS_HARMONIZE_FIX =
  "eris socrates settings harmonize [--auto on|off] [--veto-hours <1-168>] [--source-comment on|off] [--exception-card on|off] [--operator-ask on|off]";
const HARMONIZE_FIX = "eris socrates harmonize [--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <1-50>] [--timeout <1-900>]";
const REVERT_FIX = "eris socrates revert (--candidate <id> | --entry <id>) [--reason <text>]";

const onOff = (b: boolean): string => (b ? "on" : "off");
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const json = (ctx: VerbContext, value: unknown): number => (ctx.stdout.write(`${JSON.stringify(value)}\n`), 0);

const routeMissingFix = (path: string) => (status: number): string | undefined =>
  status === 404 || status === 405
    ? `this endpoint does not serve ${path}: update the server, or check the url points at a Socrates endpoint`
    : undefined;

const readSettingsFix = (status: number): string | undefined =>
  status === 404 ? "this org has no Socrates settings yet: enrol a project first" : undefined;

function parseOnOff(ctx: VerbContext, flag: string, raw: string, usage: string): boolean {
  if (raw === "on") return true;
  if (raw === "off") return false;
  fail(ctx, "socrates-flag-required", `${flag} takes on or off, not '${shownWord(raw)}'`, usage);
}

function parseBoundedInt(ctx: VerbContext, flag: string, raw: string, min: number, max: number, usage: string): number {
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    fail(ctx, "socrates-flag-required", `${flag} must be an integer between ${min} and ${max}, not '${shownWord(raw)}'`, usage);
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    fail(ctx, "socrates-flag-required", `${flag} must be an integer between ${min} and ${max}, not '${shownWord(raw)}'`, usage);
  }
  return n;
}

/** Render a `SocratesHarmonizeSettings` block in text format. */
export function renderHarmonizeSettings(h: SocratesHarmonizeSettings): string {
  const e = h.end_condition_escalation;
  return [
    `auto_harmonize: ${onOff(h.auto_harmonize)}`,
    `veto_window_hours: ${h.veto_window_hours}`,
    `end_condition_escalation: source_comment ${onOff(e.source_comment)}, exception_card ${onOff(e.exception_card)}, operator_ask ${onOff(e.operator_ask)}`,
  ].join("\n") + "\n";
}

function renderHarmonizeResult(r: SocratesHarmonizeResult): string {
  const lines = [
    `harmonized: ${plural(r.epics_scanned, "epic", "epics")} scanned, ${r.epics_closed} closed, ${r.auto_applied} auto-applied, ${plural(r.exceptions_carried, "exception", "exceptions")} carried over`,
  ];
  if (r.human_applied > 0 || r.human_rejected > 0) {
    lines.push(`  human: ${r.human_applied} applied, ${r.human_rejected} rejected`);
  }
  if (r.zombie_epics_reconciled > 0) {
    lines.push(`  reconciled: ${plural(r.zombie_epics_reconciled, "empty/deleted epic", "empty/deleted epics")}`);
  }
  if (r.judgements_queued > 0 || r.nfr_checks_queued > 0) {
    lines.push(`  queued: ${plural(r.judgements_queued, "judgement", "judgements")}, ${plural(r.nfr_checks_queued, "conflict check", "conflict checks")}`);
  }
  for (const e of r.entries) {
    const issue = e.issue_identifier === null ? "" : ` ${printable(e.issue_identifier)}`;
    const doc = e.doc_url === null ? "" : ` ${printable(e.doc_url)}`;
    lines.push(`  applied: ${printable(e.entry_id)} (${printable(e.candidate_id)})${issue}${doc}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderRevertResult(r: SocratesRevertResult): string {
  const verb = r.status === "already_reverted" ? "already reverted" : "reverted";
  const target = r.doc_url === null ? `doc ${printable(r.doc_id)}` : printable(r.doc_url);
  return `${verb} ${printable(r.entry_id)} (${printable(r.candidate_id)}): ${target}\n`;
}

function assertNoSecrets(ctx: VerbContext, input: unknown, fix: string): void {
  const leaked = scanStrings(input);
  if (leaked.length > 0) {
    fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, `${fix}; this check cannot be overridden`);
  }
}

/** `eris socrates settings harmonize`: read from `GET /v1/socrates/settings`, or write partial patch to `PUT /v1/socrates/settings/harmonize`. */
export async function runSettingsHarmonize(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings harmonize", args, ctx, { help: SETTINGS_HARMONIZE_USAGE });
  if (a === null) return 0;
  const {
    "--auto": autoRaw,
    "--veto-hours": vetoRaw,
    "--source-comment": sourceCommentRaw,
    "--exception-card": exceptionCardRaw,
    "--operator-ask": operatorAskRaw,
  } = a.flags;
  const hasEdits =
    autoRaw !== undefined ||
    vetoRaw !== undefined ||
    sourceCommentRaw !== undefined ||
    exceptionCardRaw !== undefined ||
    operatorAskRaw !== undefined;

  const endpoint = await socratesEndpoint(ctx, deps);
  if (!hasEdits) {
    const read = await postSocrates(ctx, deps, endpoint, {
      method: "GET",
      path: SOCRATES_ROUTES.settings.path,
      query: {},
      decoder: SocratesSettingsResponse,
      subject: "the settings read",
      refusalFix: readSettingsFix,
      badResponseFix: routeMissingFix(SOCRATES_ROUTES.settings.path),
    });
    if (ctx.format === "json") return json(ctx, { harmonize: read.harmonize ?? null, contract_version: read.contract_version });
    ctx.stdout.write(read.harmonize === undefined ? "harmonize: not reported by this server\n" : renderHarmonizeSettings(read.harmonize));
    return 0;
  }

  const escalation: { source_comment?: boolean; exception_card?: boolean; operator_ask?: boolean } = {};
  if (sourceCommentRaw !== undefined) escalation.source_comment = parseOnOff(ctx, "--source-comment", sourceCommentRaw, SETTINGS_HARMONIZE_FIX);
  if (exceptionCardRaw !== undefined) escalation.exception_card = parseOnOff(ctx, "--exception-card", exceptionCardRaw, SETTINGS_HARMONIZE_FIX);
  if (operatorAskRaw !== undefined) escalation.operator_ask = parseOnOff(ctx, "--operator-ask", operatorAskRaw, SETTINGS_HARMONIZE_FIX);

  const payload = {
    schema_version: SOCRATES_CONTRACT_VERSION,
    ...(autoRaw !== undefined ? { auto_harmonize: parseOnOff(ctx, "--auto", autoRaw, SETTINGS_HARMONIZE_FIX) } : {}),
    ...(vetoRaw !== undefined ? { veto_window_hours: parseBoundedInt(ctx, "--veto-hours", vetoRaw, HARMONIZE_VETO_HOURS_MIN, HARMONIZE_VETO_HOURS_MAX, SETTINGS_HARMONIZE_FIX) } : {}),
    ...(Object.keys(escalation).length > 0 ? { end_condition_escalation: escalation } : {}),
  };

  const parsed = decode(SocratesSettingsHarmonizeRequest, payload);
  if (!parsed.ok) {
    fail(ctx, "socrates-flag-required", `not a valid harmonize settings request: ${printable(parsed.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "))}`, SETTINGS_HARMONIZE_FIX);
  }
  assertNoSecrets(ctx, parsed.value, "pass harmonize settings values only");

  const { path } = SOCRATES_HARMONIZE_ROUTES.settings_harmonize;
  const receipt = await postSocrates(ctx, deps, endpoint, {
    method: "PUT",
    path,
    body: parsed.value,
    decoder: SocratesSettingsHarmonizeResponse,
    subject: "the harmonize settings change",
    refusalFix: (status: number, problem: SocratesProblem) => {
      if (status === 403 && problem.code === "admin_required") return "ask an org admin to run this command";
      if (status === 404 || status === 405) return routeMissingFix(path)(status);
      if (status === 422) return "fix the value the detail names, then run the command again";
      return undefined;
    },
    badResponseFix: routeMissingFix(path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  ctx.stdout.write(renderHarmonizeSettings(receipt.harmonize));
  return 0;
}

/** `eris socrates harmonize`: sweep open Epics (or one Epic) and auto-apply clean entries. */
export async function runHarmonize(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates harmonize", args, ctx, { help: HARMONIZE_USAGE });
  if (a === null) return 0;
  const { "--epic": epic, "--force": force, "--filter-nfr-conflicts": filterNfr, "--limit": limitRaw, "--timeout": timeoutRaw } = a.flags;
  if (epic !== undefined && limitRaw !== undefined) {
    fail(ctx, "socrates-flag-required", "--limit applies to an org-wide sweep and cannot be combined with --epic", HARMONIZE_FIX);
  }
  if (epic !== undefined) assertNoSecrets(ctx, { "--epic": epic }, "remove the secret from --epic");
  const limit = limitRaw === undefined ? undefined : parseBoundedInt(ctx, "--limit", limitRaw, 1, HARMONIZE_LIMIT_MAX, HARMONIZE_FIX);
  const timeoutS = timeoutRaw === undefined ? undefined : parseBoundedInt(ctx, "--timeout", timeoutRaw, 1, HARMONIZE_TIMEOUT_MAX_S, HARMONIZE_FIX);

  const parsed = decode(SocratesHarmonizeRequest, {
    schema_version: SOCRATES_CONTRACT_VERSION,
    ...(epic !== undefined ? { epic } : {}),
    ...(force === true ? { force: true } : {}),
    ...(filterNfr === true ? { filter_nfr_conflicts: true } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (!parsed.ok) {
    fail(ctx, "socrates-flag-required", `not a valid harmonize request: ${printable(parsed.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "))}`, HARMONIZE_FIX);
  }
  assertNoSecrets(ctx, parsed.value, "remove the secret from the arguments");

  const { path } = SOCRATES_HARMONIZE_ROUTES.harmonize;
  const result = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "POST",
    path,
    body: parsed.value,
    decoder: SocratesHarmonizeResponse,
    subject: epic === undefined ? "the harmonize sweep" : `the harmonize of ${printable(epic)}`,
    refusalFix: (status: number, problem: SocratesProblem) => {
      if (status === 403 && problem.code === "admin_required") return "ask an org admin to run this command";
      if (status === 404) {
        return problem.detail.includes("socrates_epic_not_found") || problem.detail.includes("socrates_project_missing")
          ? "check the Epic identifier, or run 'eris socrates status' to list open Epics"
          : routeMissingFix(path)(status);
      }
      if (status === 405) return routeMissingFix(path)(status);
      if (status === 409) return "follow the step named above, then run the command again";
      return undefined;
    },
    badResponseFix: routeMissingFix(path),
    ...(timeoutS !== undefined ? { timeoutMs: timeoutS * 1000 } : {}),
    timeoutFix: `the sweep may still finish on the server: check 'eris socrates status', or pass --timeout <seconds> (up to ${HARMONIZE_TIMEOUT_MAX_S}) to wait longer`,
  });
  if (ctx.format === "json") return json(ctx, result);
  ctx.stdout.write(renderHarmonizeResult(result));
  return 0;
}

/** `eris socrates revert`: supersede a previously applied living-doc entry. */
export async function runRevert(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates revert", args, ctx, { help: REVERT_USAGE });
  if (a === null) return 0;
  const { "--candidate": candidate, "--entry": entry, "--reason": reason } = a.flags;
  if (candidate === undefined && entry === undefined) {
    fail(ctx, "socrates-flag-required", "missing --candidate <id> or --entry <id>", REVERT_FIX);
  }
  if (candidate !== undefined && entry !== undefined) {
    fail(ctx, "socrates-flag-required", "pass either --candidate <id> or --entry <id>, not both", REVERT_FIX);
  }
  assertNoSecrets(
    ctx,
    {
      ...(candidate !== undefined ? { "--candidate": candidate } : {}),
      ...(entry !== undefined ? { "--entry": entry } : {}),
      ...(reason !== undefined ? { "--reason": reason } : {}),
    },
    "remove the secret from the arguments",
  );

  const parsed = decode(SocratesRevertRequest, {
    schema_version: SOCRATES_CONTRACT_VERSION,
    ...(candidate !== undefined ? { candidate_id: candidate } : {}),
    ...(entry !== undefined ? { entry_id: entry } : {}),
    ...(reason !== undefined ? { reason } : {}),
  });
  if (!parsed.ok) {
    fail(ctx, "socrates-flag-required", `not a valid revert request: ${printable(parsed.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "))}`, REVERT_FIX);
  }

  const { path } = SOCRATES_HARMONIZE_ROUTES.revert;
  const receipt = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "POST",
    path,
    body: parsed.value,
    decoder: SocratesRevertResponse,
    subject: `the revert of ${printable(candidate ?? entry ?? "")}`,
    refusalFix: (status: number, problem: SocratesProblem) => {
      if (status === 403 && problem.code === "admin_required") return "ask an org admin to run this command";
      if (status === 404) {
        return problem.detail.includes("socrates_candidate_not_found")
          ? "check the candidate or entry id: 'eris socrates settings detail' lists recently auto-harmonized entries"
          : routeMissingFix(path)(status);
      }
      if (status === 405) return routeMissingFix(path)(status);
      if (status === 409) {
        if (problem.detail.includes("socrates_entry_ambiguous")) return "pass --candidate <id> instead of --entry to disambiguate";
        if (problem.detail.includes("socrates_revert_canon_refused")) return "Canon entries cannot be reverted here; use 'eris socrates dream' or edit the Canon doc in Linear";
        return "follow the step named above, then run the command again";
      }
      return undefined;
    },
    badResponseFix: routeMissingFix(path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  ctx.stdout.write(renderRevertResult(receipt));
  return 0;
}
