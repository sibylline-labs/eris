/**
 * consult.ts — `eris socrates consult [--canon|--practices|--brief]`, loaded only when `eris socrates
 * consult` dispatches (./submit.ts routes the group).
 *
 * Reads living docs from the Socrates endpoint and renders them for the local agent:
 *   - Default (compact): active entries only (ID/hash, title, statement, active amendments, plus any
 *     `## Open conflicts`), stripping `sources:`, dates, `scope:`, `superseded-by:`, and `## Superseded`.
 *     Unstructured prose docs (`one_pager`) pass through intact.
 *   - `--index`: one-line index per active entry (plus `one_pager` intact) for two-step discovery.
 *   - `--get <ref>...`, `--query <text>`, `--section <name>...`: deterministic client-side selection
 *     across the read docs.
 *   - `--raw`: verbatim Linear markdown as stored (for provenance/audit).
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the request and filter
 *     arguments: a gitleaks hit refuses it (`socrates-secret-detected`).
 *   - A consult is a read: a GET with a query and no body (./client.ts types the two apart), one
 *     attempt per doc, no retry, no state kept.
 *   - Doc text reaches stdout only through `renderSection`, which strips terminal controls
 *     (`printableMarkdown`). Plain `--output json` (no view/filter flags) carries the server's text
 *     unmodified, as JSON.
 *   - A reply must be the doc that was asked for; one that names another doc is `socrates-bad-response`.
 *   - Output is held back until every doc is read: a refusal that aborts a brief prints no half-brief.
 *   - A brief skips a doc only when the endpoint says it is not there (404, 409) and says so on stderr
 *     with the refusal's settings link; any other refusal aborts it. A brief that read no doc fails
 *     with the first refusal.
 */

import * as Schema from "effect/Schema";
import { scanStrings } from "eris/outbound-scan";
import { renderConsultDoc, type ConsultViewMode, type ConsultViewOptions, type ConsultViewResult } from "eris/socrates-core";
import { readArgs, renderWarnLines, type VerbContext } from "../../src/cli/plugin";
import { fail, printable, printableMarkdown, refuse, type SocratesCall, type SocratesDeps, type SocratesEndpoint, sendSocrates, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { SocratesProblem } from "./socrates-contract.v1";
import { ProjectHint, SOCRATES_ROUTES, SocratesConsultRequest, SocratesConsultResponse, type SocratesConsultResult, type SocratesDocKind } from "./socrates-contract.v1.verbs";

type DocKind = typeof SocratesDocKind.Type;

const LINEAR_ISSUES_PATH = "/v1/linear/issues";
const LINEAR_CONTRACT_VERSION = "linear-contract/v1";
const LINEAR_ISSUE_KEY_RE = /^[A-Z0-9]{1,16}-[1-9][0-9]{0,8}$/;

const LinearIssueProject = Schema.Struct({
  id: ProjectHint,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const LinearIssueProjectReply = Schema.Struct({
  issue: Schema.Struct({
    identifier: Schema.String,
    project: Schema.optionalKey(Schema.NullOr(LinearIssueProject)),
  }),
  contract_version: Schema.Literal(LINEAR_CONTRACT_VERSION),
});

const LinearIssueProjectResponse = Schema.Union([LinearIssueProjectReply, SocratesProblem]);

/** Bounded uppercase Linear issue key (`ABC-123`, `4U-12`): at least one letter, no whitespace, slashes, or control characters. */
function normalizeIssueKey(raw: string): string | null {
  const upper = raw.toUpperCase();
  return LINEAR_ISSUE_KEY_RE.test(upper) && /[A-Z]/.test(upper) ? upper : null;
}

/** WARN lines this module prints; each has a docs/ERRORS.md heading. */
export type SocratesWarnSlug = "socrates-doc-unavailable" | "socrates-ref-not-found" | "socrates-canon-leg-unset";

/** The brief's docs, in the order they print: the project's own docs lead, Canon (team, then org) follows the Load-Bearing Decisions, and Practices come last. */
export const BRIEF_DOCS: readonly DocKind[] = ["one_pager", "lbd", "canon", "ka", "retro", "practices"];

/** What each selecting flag reads. */
const DOCS_BY_FLAG = { "--canon": ["canon"], "--practices": ["practices"], "--brief": BRIEF_DOCS } as const satisfies Record<string, readonly DocKind[]>;

/** The statuses that mean "this org has no such doc": a brief skips it, any other refusal aborts. */
const MISSING_DOC = new Set([404, 409]);

export const CONSULT_USAGE = `Usage: eris socrates consult [--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...]

Read living docs from the Socrates endpoint and print active entries (compact by default).

  --canon              the Canon: with --project, --team or --issue, the team's Canon then the org's; alone, the org's
  --practices          the project's Practices doc
  --brief              the project's 1-Pager, Load-Bearing Decisions, then Canon (the project's team Canon and
                       the org's), Key Assumptions, Retro Findings and Practices, each under a
                       '<!-- eris socrates consult: <doc> <url> -->' line (the default when no flag is given)
  --project <name>     the enrolled project; required when the org enrols several
  --issue <key>        resolve --project from this Linear issue's project (e.g. ABC-123; not with --project, --team or --org-canon)
  --team <key|id>      with --canon: that Linear team's Canon then the org's (not with --project or --issue)
  --org-canon          with --canon: the org's Canon only (not with --project, --team or --issue)
  --index              one-line index per active entry (1-Pager intact) for progressive lookup
  --raw                verbatim Linear markdown including sources, metadata and superseded entries
  --get <ref>          fetch specific entries by ID, 8-hex hash, or an ID the entry folded (repeatable or comma-separated)
  --query <text>       filter active entries matching all whitespace-separated terms
  --section <name>     filter active entries whose section heading contains this text (repeatable)

Compact text output omits '## Superseded' and metadata lines (sources, scope, dates) while keeping
entry IDs/hashes, statements, active amendments and '## Open conflicts'. Combine '--get <ref>' with
'--raw' to inspect full sources for one entry.

A doc the org does not have is skipped in a brief with a WARN naming it (and the settings link when the
endpoint sent one); a brief that read nothing fails. '--canon' with no Canon doc chosen fails with the
link to the setting. When only one of the team and org Canons is chosen, that one is printed with a WARN
naming the other; only when neither is chosen does it fail. Doc text is shown with terminal control
characters removed.

--output json prints {docs: [{doc, title, url, markdown, fetched_at, contract_version, sources?}],
unavailable: [{doc, status, code, detail, settings?}], contract_version}; a Canon doc carries sources:
[{tier, team_key?, title, url}] when the endpoint served it by tier. With --index, --get, --query or --section,
each doc carries its projected markdown and entries, plus view and missing_refs at top level.

Sign in first with 'eris login'.
`;

const makeRefusalFix =
  (resolvedFromIssue?: { issueKey: string; label: string }) =>
  (status: number): string | undefined => {
    if (status === 404) {
      if (resolvedFromIssue !== undefined) {
        return `pass --project <name>: issue ${resolvedFromIssue.issueKey} belongs to project ${JSON.stringify(printable(resolvedFromIssue.label))}, which may not be enrolled or may not have created that doc yet`;
      }
      return "pass --project <name>: the detail lists the enrolled projects, and a doc the project has not created yet is not served";
    }
    if (status === 409) return "ask an org admin to choose a Canon doc in Socrates settings";
    return undefined;
  };

const badResponseFix = (status: number): string | undefined =>
  status === 404 || status === 405 ? `this endpoint does not serve ${SOCRATES_ROUTES.consult.path}: update the server, or check the url points at a Socrates endpoint` : undefined;

const issueRefusalFix = (status: number, problem: Parameters<typeof refuse>[1]): string | undefined => {
  if (status === 404 && problem.code === "issue_not_found") return "check the issue key in Linear, or pass --project <name> instead";
  if (status === 409 && problem.code === "linear_disconnected") return "an org admin reconnects Linear from the dashboard, then run the command again";
  return "check the issue key, or pass --project <name> instead";
};

const issueBadResponseFix = (status: number): string | undefined =>
  status === 404 || status === 405 ? `this endpoint does not serve ${LINEAR_ISSUES_PATH}/{key}: update the server, or pass --project <name> instead` : undefined;

/**
 * Look up `issueKey` on the gateway's Linear route and return its Linear project id and display label.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/linear
 *   gated_by: srn:contract:olympus/object/token
 */
async function resolveIssueProject(
  ctx: VerbContext,
  deps: SocratesDeps,
  endpoint: SocratesEndpoint,
  issueKey: string,
): Promise<{ id: string; label: string }> {
  const call: SocratesCall<typeof LinearIssueProjectReply.Type> = {
    method: "GET",
    path: `${LINEAR_ISSUES_PATH}/${encodeURIComponent(issueKey)}`,
    query: {},
    decoder: LinearIssueProjectResponse,
    subject: `the lookup of issue ${issueKey}`,
    refusalFix: issueRefusalFix,
    badResponseFix: issueBadResponseFix,
  };
  const outcome = await sendSocrates(ctx, deps, endpoint, call);
  if (outcome.kind === "problem") refuse(ctx, outcome.problem, call);
  const { issue } = outcome.reply;
  if (issue.identifier.toUpperCase() !== issueKey) {
    fail(
      ctx,
      "socrates-bad-response",
      `asked for issue ${issueKey} and the endpoint answered with issue ${printable(issue.identifier)}`,
      "check the url points at the gateway endpoint, or pass --project <name> instead",
    );
  }
  if (issue.project === undefined || issue.project === null) {
    fail(
      ctx,
      "socrates-issue-no-project",
      `issue ${issueKey} has no Linear project`,
      `assign ${issueKey} to a project in Linear, pass --project <name>, or run 'eris socrates consult --canon' for Canon alone`,
    );
  }
  const name = (issue.project.name ?? "").trim();
  return { id: issue.project.id, label: name === "" ? issue.project.id : name };
}

function buildRequests(
  docs: readonly DocKind[],
  project: string | undefined,
  team: string | undefined,
  orgCanon: boolean,
  ctx: VerbContext,
  usage: string,
): (typeof SocratesConsultRequest.Type)[] {
  return docs.map((doc) => {
    // Canon alone names its tier: --org-canon the org's, --project/--team/--issue the team's then the org's. With none, the field stays unsent and the endpoint answers the org Canon as before.
    const tiered = doc === "canon" ? (orgCanon ? { scope: "org" } : project !== undefined || team !== undefined ? { scope: "effective" } : {}) : {};
    const parsed = decode(SocratesConsultRequest, {
      doc,
      ...(typeof project === "string" && !orgCanon ? { project } : {}),
      ...(typeof team === "string" ? { team } : {}),
      ...tiered,
    });
    if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a project or team name: ${printable(parsed.issues.map((i) => i.message).join(", "))}`, usage);
    return parsed.value;
  });
}

/** Split repeatable comma-delimited flags into trimmed, non-empty values. */
function splitListFlag(rawValues: readonly string[], flagName: string, ctx: VerbContext, usage: string): string[] {
  const out: string[] = [];
  for (const raw of rawValues) {
    const parts = raw.split(",").map((p) => p.trim());
    if (parts.some((p) => p === "")) fail(ctx, "socrates-flag-required", `${flagName} requires a non-empty value`, usage);
    out.push(...parts);
  }
  return out;
}

/** One section of the output: the markdown, with a marker line above it in a brief, ending in a newline. */
function renderSection(result: SocratesConsultResult, markdown: string, marked: boolean): string {
  const clean = printableMarkdown(markdown);
  const body = clean === "" || clean.endsWith("\n") ? clean : `${clean}\n`;
  const marker = marked ? `<!-- eris socrates consult: ${result.doc} ${printable(result.url).replace(/>/g, "%3E")} -->\n` : "";
  return `${marker}${body}`;
}

export async function runConsult(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates consult", args, ctx, { help: CONSULT_USAGE });
  if (a === null) return 0;
  const usage = "eris socrates consult [--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...]";
  const chosen = (Object.keys(DOCS_BY_FLAG) as (keyof typeof DOCS_BY_FLAG)[]).filter((f) => a.flags[f] === true);
  if (chosen.length > 1) fail(ctx, "socrates-flag-required", `pass one of --canon, --practices, --brief, not ${chosen.join(" and ")}`, usage);

  const asIndex = a.flags["--index"] === true;
  const asRaw = a.flags["--raw"] === true;
  if (asIndex && asRaw) fail(ctx, "socrates-flag-required", "pass --index or --raw, not both", usage);
  const mode: ConsultViewMode = asIndex ? "index" : asRaw ? "raw" : "compact";

  const refs = splitListFlag(a.flags["--get"], "--get", ctx, usage);
  const sections = splitListFlag(a.flags["--section"], "--section", ctx, usage);
  const query = a.flags["--query"];
  if (query !== undefined && query.trim() === "") fail(ctx, "socrates-flag-required", "--query requires non-empty text", usage);
  const filtering = refs.length > 0 || sections.length > 0 || query !== undefined;
  const explicitViewOrFilter = asIndex || asRaw || filtering;

  const project = a.flags["--project"];
  const issue = a.flags["--issue"];
  const team = a.flags["--team"];
  const orgCanon = a.flags["--org-canon"] === true;
  if ((team !== undefined || orgCanon) && a.flags["--canon"] !== true) fail(ctx, "socrates-flag-required", `${team !== undefined ? "--team" : "--org-canon"} reads a Canon: pass --canon with it`, usage);
  if (team !== undefined && project !== undefined) fail(ctx, "socrates-flag-required", "pass --project or --team, not both: a project's team Canon follows its Linear team", usage);
  if (issue !== undefined && project !== undefined) fail(ctx, "socrates-flag-required", "pass --project or --issue, not both", usage);
  if (issue !== undefined && team !== undefined) fail(ctx, "socrates-flag-required", "pass --issue or --team, not both: an issue's team Canon follows its Linear project", usage);
  if (orgCanon && (team !== undefined || project !== undefined || issue !== undefined)) fail(ctx, "socrates-flag-required", "--org-canon reads the org Canon alone: drop --project, --team and --issue", usage);
  const docs: readonly DocKind[] = chosen[0] === undefined ? BRIEF_DOCS : DOCS_BY_FLAG[chosen[0]];
  const brief = docs.length > 1;

  const leakedArgs = scanStrings({
    ...(project === undefined ? {} : { project }),
    ...(team === undefined ? {} : { team }),
    ...(issue === undefined ? {} : { issue }),
    refs,
    sections,
    ...(query === undefined ? {} : { query }),
  });
  if (leakedArgs.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leakedArgs.map((h) => h.rule).join(", ")}); nothing was sent`, "remove the secret from the arguments; this check cannot be overridden");

  let issueKey: string | undefined;
  if (issue !== undefined) {
    const normalized = normalizeIssueKey(issue);
    if (normalized === null) fail(ctx, "socrates-flag-required", `not a Linear issue key: ${printable(issue)}`, usage);
    issueKey = normalized;
  }

  // Validate explicit --project / --team before resolving credentials or sending anything.
  let requests = issueKey === undefined ? buildRequests(docs, project, team, orgCanon, ctx, usage) : undefined;

  const endpoint: SocratesEndpoint = await socratesEndpoint(ctx, deps);
  let projectLabel = project;
  let resolvedFromIssue: { issueKey: string; label: string } | undefined;
  if (issueKey !== undefined) {
    const resolved = await resolveIssueProject(ctx, deps, endpoint, issueKey);
    const leakedResolved = scanStrings({ project: resolved.id });
    if (leakedResolved.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the resolved project id (${leakedResolved.map((h) => h.rule).join(", ")}); nothing was sent`, "pass --project <name> instead");
    projectLabel = resolved.label;
    resolvedFromIssue = { issueKey, label: resolved.label };
    requests = buildRequests(docs, resolved.id, undefined, false, ctx, usage);
  }
  const refusalFix = makeRefusalFix(resolvedFromIssue);
  const read: SocratesConsultResult[] = [];
  const skipped: { doc: DocKind; problem: Parameters<typeof refuse>[1]; call: SocratesCall<SocratesConsultResult> }[] = [];
  for (const request of requests!) {
    const call: SocratesCall<SocratesConsultResult> = {
      method: "GET",
      path: SOCRATES_ROUTES.consult.path,
      query: { doc: request.doc, ...(request.project === undefined ? {} : { project: request.project }), ...(request.team === undefined ? {} : { team: request.team }), ...(request.scope === undefined ? {} : { scope: request.scope }) },
      decoder: SocratesConsultResponse,
      subject: `the ${request.doc} doc`,
      refusalFix,
      badResponseFix,
    };
    const outcome = await sendSocrates(ctx, deps, endpoint, call);
    if (outcome.kind === "reply") {
      if (outcome.reply.doc !== request.doc) fail(ctx, "socrates-bad-response", `asked for the ${request.doc} doc and the endpoint answered with the ${printable(outcome.reply.doc)} doc`, "check the url points at a Socrates endpoint");
      read.push(outcome.reply);
      continue;
    }
    if (!brief || !MISSING_DOC.has(outcome.problem.status)) refuse(ctx, outcome.problem, call);
    skipped.push({ doc: request.doc, problem: outcome.problem, call });
  }
  const first = skipped[0];
  if (read.length === 0 && first !== undefined) refuse(ctx, first.problem, first.call);

  const slug: SocratesWarnSlug = "socrates-doc-unavailable";
  const absent: DocKind[] = [];
  for (const { doc, problem } of skipped) {
    const settings = problem._links?.settings?.href;
    if (brief && problem.status === 404 && problem.code === "not_found" && settings === undefined) {
      absent.push(doc);
      continue;
    }
    const why = settings !== undefined ? `open ${printable(settings)} to change the setting` : printable(problem.detail);
    ctx.stderr.write(renderWarnLines(`${doc} is unavailable (HTTP ${problem.status} ${printable(problem.code)}): ${why}`, slug));
  }
  if (absent.length > 0) {
    ctx.stderr.write(renderWarnLines(`absent docs (not created yet): ${absent.join(", ")}`, slug));
  }

  for (const result of read) {
    const request = requests!.find((r) => r.doc === result.doc);
    if (result.doc !== "canon" || request?.scope !== "effective" || result.sources === undefined) continue;
    const tiers = new Set(result.sources.map((src) => src.tier));
    const subject = request.team !== undefined ? `team ${request.team}` : `project ${printable(projectLabel ?? request.project ?? "(the enrolled project)")}`;
    for (const [tier, label] of [["team", `the Canon for ${subject}'s team`], ["org", "the org Canon"]] as const) {
      if (!tiers.has(tier)) ctx.stderr.write(renderWarnLines(`${label} is not chosen: printing the ${tier === "team" ? "org" : "team"} Canon alone`, "socrates-canon-leg-unset"));
    }
  }

  const viewOptions: ConsultViewOptions = {
    mode,
    ...(refs.length > 0 ? { refs } : {}),
    ...(sections.length > 0 ? { sections } : {}),
    ...(query !== undefined ? { query } : {}),
  };

  const projected: { doc: SocratesConsultResult; view: ConsultViewResult }[] = read.map((d) => ({
    doc: d,
    view: renderConsultDoc(d.markdown, viewOptions),
  }));

  const matchedRefs = new Set<string>();
  for (const p of projected) for (const r of p.view.matchedRefs) matchedRefs.add(r);
  const missingRefs = refs.filter((r) => !matchedRefs.has(r.toLowerCase()));
  if (missingRefs.length > 0) {
    ctx.stderr.write(renderWarnLines(`requested ref(s) not found in active entries: ${missingRefs.map(printable).join(", ")}`, "socrates-ref-not-found"));
  }

  if (ctx.format === "json") {
    const unavailable = skipped.map(({ doc, problem }) => ({
      doc,
      status: problem.status,
      code: problem.code,
      detail: problem.detail,
      ...(problem._links?.settings === undefined ? {} : { settings: problem._links.settings.href }),
    }));
    if (!explicitViewOrFilter) {
      ctx.stdout.write(`${JSON.stringify({ docs: read, unavailable, contract_version: read[0]?.contract_version })}\n`);
      return 0;
    }
    const jsonDocs = projected
      .filter((p) => !filtering || p.view.markdown !== "")
      .map((p) => ({
        ...p.doc,
        markdown: p.view.markdown,
        ...(p.view.structured ? { entries: p.view.entries.map(({ raw: _raw, ...rest }) => rest), open_conflicts: p.view.openConflicts.map(({ raw: _raw, ...rest }) => rest), superseded_omitted: p.view.supersededCount } : {}),
      }));
    ctx.stdout.write(`${JSON.stringify({ view: mode, docs: jsonDocs, unavailable, ...(missingRefs.length > 0 ? { missing_refs: missingRefs } : {}), contract_version: read[0]?.contract_version })}\n`);
    return 0;
  }

  const visible = filtering ? projected.filter((p) => p.view.markdown !== "") : projected;
  if (visible.length === 0) {
    ctx.stdout.write("(no matching entries)\n");
    return 0;
  }
  ctx.stdout.write(visible.map((p) => renderSection(p.doc, p.view.markdown, brief)).join(brief ? "\n" : ""));
  return 0;
}
