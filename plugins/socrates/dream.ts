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

import { scanStrings } from "eris/outbound-scan";
import { readArgs, type VerbContext } from "../../src/cli/plugin";
import { fail, postSocrates, printable, type SocratesDeps, type SocratesEndpoint, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { SOCRATES_CONTRACT_VERSION } from "./socrates-contract.v1";
import { SOCRATES_ROUTES, SocratesDreamGetRequest, SocratesDreamRequest, SocratesDreamResponse, type SocratesDreamResult } from "./socrates-contract.v1.verbs";

export const DREAM_USAGE = `Usage: eris socrates dream [--team <key|id>] [--dry-run | --apply]
       eris socrates dream --run <id>
       eris socrates dream --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply]

Audit the org's Canon docs and propose entries to retire (the rule no longer
applies), demote (it belongs to one team or project) or fold (an entry and its
amendments become one entry). Only an org admin may run it.

The default is a dry run: it prints the proposals and files nothing. --apply
files each one as a sub-issue of today's review Epic. Canon changes only when a
person marks a sub-issue Done; one marked Canceled is withheld from later runs
until its cooldown passes. A run can take a few minutes; this command waits, and
prints the run's id on stderr.

--output json prints {run_id, status, dry_run, proposals: [{action, entry,
entry_hash, doc, to?, title, statement, reason, evidence, dormant,
candidate_id?}], suppressed: [{action, entry, entry_hash, cooldown_until}],
tombstones_cleared?, contract_version}.

  --team <key|id>      audit that Linear team's Canon only
  --dry-run            propose and file nothing (the default)
  --apply              file the proposals, or with --reset-tombstones clear
  --run <id>           wait for and print a run already started
  --reset-tombstones   forget rejected proposals; without --apply, count them
  --hash <8hex>        with --reset-tombstones: only the entry with this hash

Sign in first with 'eris login'.
`;

const POLL_MS = 5_000;
/** Longer than the server's own limit on a run. */
const WAIT_MS = 12 * 60_000;
const USAGE = "eris socrates dream [--team <key|id>] [--dry-run | --apply] | --run <id> | --reset-tombstones [--hash <8hex>] [--apply]";

const refusalFix = (status: number): string | undefined => {
  if (status === 403) return "ask an org admin to run this command";
  if (status === 404) return "check the id or team you passed, then run the command again";
  if (status === 409) return "follow the step named above, then run the command again";
  return undefined;
};
const badResponseFix = (status: number): string | undefined =>
  status === 404 || status === 405 ? `this endpoint does not serve ${SOCRATES_ROUTES.dream.path}: update the server, or check the url points at a Socrates endpoint` : undefined;

const readRun = (ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint, runId: string): Promise<SocratesDreamResult> =>
  postSocrates(ctx, deps, endpoint, {
    method: "GET",
    path: SOCRATES_ROUTES.dream_get.path.replace("{run_id}", encodeURIComponent(runId)),
    query: {},
    decoder: SocratesDreamResponse,
    subject: "the Canon dream read",
    refusalFix,
    badResponseFix,
  });

/** Read the run until it is done, or exit 1 when it failed or the wait ran out. */
async function waitFor(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint, first: SocratesDreamResult): Promise<SocratesDreamResult> {
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  let run = first;
  const runId = run.run_id;
  if (runId === null) return run;
  if (run.status === "running") ctx.stderr.write(`Canon dream ${printable(runId)} is running\n`);
  for (let waited = 0; run.status === "running"; waited += POLL_MS) {
    if (waited >= WAIT_MS) fail(ctx, "socrates-dream-pending", `Canon dream ${printable(runId)} has not finished after ${WAIT_MS / 60_000} minutes`, `eris socrates dream --run ${printable(runId)}`);
    await sleep(POLL_MS);
    run = await readRun(ctx, deps, endpoint, runId);
  }
  if (run.status === "failed") fail(ctx, "socrates-dream-failed", `Canon dream ${printable(runId)} failed (${printable(run.code ?? "no code")}); nothing was filed`, "run the command again; if it fails again, ask whoever runs the endpoint to read its logs for this run id");
  return run;
}

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }).replace(" ", "-");

function render(run: SocratesDreamResult): string {
  const filed = run.proposals.filter((p) => p.candidate_id !== undefined).length;
  let out = run.dry_run ? `dry run: ${count(run.proposals.length, "proposal")}, nothing filed\n` : `filed for review: ${count(filed, "proposal")}\n`;
  for (const p of run.proposals) {
    const where = p.doc.tier === "org" ? "org Canon" : `${p.doc.team_key ?? "team"} Canon`;
    const to = p.to === undefined ? "" : ` -> ${p.to.kind === "canon" ? `${p.to.name} Canon` : `${p.to.name} decisions`}`;
    out += `  ${p.action} ${printable(p.entry)} (${printable(where)}${printable(to)}): ${printable(p.title)}\n`;
    if (p.action === "fold") out += `    becomes: ${printable(p.statement)}\n`;
    out += `    why: ${printable(p.reason)}${p.dormant ? " [idle]" : ""}\n`;
    for (const line of p.evidence) out += `    evidence: ${printable(line)}\n`;
  }
  for (const s of run.suppressed) out += `withheld: ${s.action} ${printable(s.entry)} (${s.entry_hash}), rejected; asked again after ${day(s.cooldown_until)}\n`;
  if (run.dry_run && run.proposals.length > 0) out += "file them with: eris socrates dream --apply\n";
  return out;
}

export async function runDream(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates dream", args, ctx, { help: DREAM_USAGE });
  if (a === null) return 0;
  const apply = a.flags["--apply"] === true;
  const reset = a.flags["--reset-tombstones"] === true;
  const { "--team": team, "--hash": hash, "--run": run } = a.flags;
  if (apply && a.flags["--dry-run"] === true) fail(ctx, "socrates-flag-required", "pass either --dry-run or --apply, not both", USAGE);
  if (hash !== undefined && !reset) fail(ctx, "socrates-flag-required", "--hash needs --reset-tombstones", USAGE);
  if (run !== undefined && (apply || reset || team !== undefined || a.flags["--dry-run"] === true)) fail(ctx, "socrates-flag-required", "--run reads a run already started and takes no other flag", USAGE);

  const request = run === undefined ? decode(SocratesDreamRequest, { schema_version: SOCRATES_CONTRACT_VERSION, dry_run: !apply, ...(team === undefined ? {} : { team }), ...(reset ? { reset_tombstones: true } : {}), ...(hash === undefined ? {} : { hash }) }) : decode(SocratesDreamGetRequest, { run_id: run });
  if (!request.ok) fail(ctx, "socrates-flag-required", `not a valid ${printable(request.issues.map((i) => i.path.join(".")).join(", ") || "request")}: --team takes a team's key or id, --hash 8 lowercase hex, --run a run id`, USAGE);
  const leaked = scanStrings(request.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the team's key or the run's id; this check cannot be overridden");

  const endpoint = await socratesEndpoint(ctx, deps);
  const first =
    run !== undefined
      ? await readRun(ctx, deps, endpoint, run)
      : await postSocrates(ctx, deps, endpoint, { path: SOCRATES_ROUTES.dream.path, body: request.value, decoder: SocratesDreamResponse, subject: reset ? "the tombstone reset" : "the Canon dream", refusalFix, badResponseFix });
  const done = await waitFor(ctx, deps, endpoint, first);

  if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify(done)}\n`);
  else if (done.status === "reset") ctx.stdout.write(done.dry_run ? `${count(done.tombstones_cleared ?? 0, "rejection")} would be cleared; clear with --apply\n` : `cleared: ${count(done.tombstones_cleared ?? 0, "rejection")}\n`);
  else ctx.stdout.write(render(done));
  return 0;
}
