/**
 * settings-panels.ts — `eris socrates settings policy|enrolment|projects|assets|health|usage|detail|teams|canon`,
 * `eris socrates enrol` and `eris socrates scope`: the CLI side of the dash's settings panels. Loaded with ./settings.ts,
 * which routes the group, or from ./submit.ts.
 *
 * Every read is the one `GET /v1/socrates/settings` read model, except `projects`, `detail`, `teams` and
 * `scope` (which `assets` reads too), which have a route each; the writes are admin-only PUTs. The server owns the admin check, the
 * policy version and the hash; these verbs name the change and print the receipt.
 *
 * Invariants:
 *   - A response is read only through the route's decoder (./client.ts owns the exchange).
 *   - A policy change is read-modify-write: the draft is the served policy plus the flags, and the
 *     PUT carries the version that was read as `expected_version`, so a policy that moved since is
 *     refused (409) and never overwritten. A change that changes nothing sends nothing.
 *   - `--preview` sends nothing but the read: it prints the draft's difference from the served
 *     policy. The hash a save would carry is the server's, so it is not shown.
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the write's body, or over the
 *     project id `teams` puts in its path.
 *   - `assets` sends only the lists its flags name: the server keeps a list left out and replaces one sent.
 *   - Text a server sent is shown only after control characters are stripped; `--output json` prints
 *     the decoded reply.
 */

import { scanStrings } from "eris/outbound-scan";
import { readArgs, shownWord, type VerbContext } from "../../src/cli/plugin";
import { fail, postSocrates, printable, type SocratesDeps, type SocratesEndpoint, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { SOCRATES_CONTRACT_VERSION, SOCRATES_TEAM_CANON_VERSION, type SocratesProblem } from "./socrates-contract.v1";
import { SOCRATES_ROUTES, SOCRATES_READ_ROUTES, SOCRATES_SCOPE_ROUTES, SocratesPolicy, type SocratesProjectAssets, SocratesProjectTeamsRequest, SocratesProjectTeamsResponse, SocratesScopeResponse, type SocratesScopeResult, SocratesSettingsAssetsRequest, SocratesSettingsAssetsResponse, SocratesSettingsCanonRequest, SocratesSettingsDetailResponse, SocratesSettingsEnrolmentRequest, SocratesSettingsEnrolmentResponse, SocratesSettingsPolicyRequest, SocratesSettingsProjectsResponse, SocratesSettingsResponse, type SocratesSettingsResult, SocratesSettingsWriteResponse } from "./socrates-contract.v1.verbs";

type Policy = typeof SocratesPolicy.Type;

export const POLICY_USAGE = `Usage: eris socrates settings policy [--threshold <n>] [--verbosity <v>] [--escalation <e>]
                                   [--reporting <r>] [--auto-resolve on|off]
                                   [--gate <key>=on|off]... [--weight <key>=<n>]... [--preview]

Show the org's scoring policy, or change it (an org admin's). With no flag it prints the served
policy; with a flag it saves the policy with that change as a new version, stamped with a new hash.

  --threshold <n>        the score a candidate must reach
  --verbosity <v>        spine, load_bearing, considered, chatty or everything
  --escalation <e>       off, evidence or connected_repos
  --reporting <r>        pulse, epic_comment or none
  --auto-resolve on|off  whether a closed review Epic resolves its entries
  --gate <key>=on|off    turn a gate on or off; <key> must be a gate the policy already has
  --weight <key>=<n>     set a gate's weight
  --preview              print what the change would alter and send nothing

The save carries the version that was read: when someone saved since, it is refused and nothing is
overwritten; run the command again. A change that alters nothing is not sent.

--output json prints the served view {policy: {rubric_version, version, source, policy_hash, policy,
updated_at}, contract_version}; with a flag, the saved receipt; with --preview, {preview: true,
version, policy_hash, policy, draft, changes: [{field, from, to}], contract_version}.

Sign in first with 'eris login'.
`;

export const ENROLMENT_USAGE = `Usage: eris socrates settings enrolment
       eris socrates settings enrolment <project> [--remove]

With no <project>, list the projects enrolled in Socrates, how each was enrolled (label or stub) and
its Linear link. With a <project>, enrol it (an org admin's), or with --remove unenrol it; this is
the same write as 'eris socrates enrol'.

  <project>  the Linear project's name (any case) or id; a name two projects share is refused
  --remove   unenrol the project instead

--output json prints {projects: [{id, name, source, url}], contract_version}; with a <project>, the
receipt {project, enrolled, source, contract_version}, where project is the Linear id it resolved to.

Sign in first with 'eris login'.
`;

export const PROJECTS_USAGE = `Usage: eris socrates settings projects

List the Linear projects Socrates can read, an org admin's: each with its Linear id and link and whether it is
already enrolled (and how, label or stub). Two projects can share a name: pass the id to 'enrol' then. To enrol one, run 'eris socrates enrol <project>' with its
name or id.

--output json prints {projects: [{id, name, url, enrolled, source, readable}], contract_version}; readable
is false for an enrolled project the Linear app's project listing lacks.

Sign in first with 'eris login'.
`;

export const ENROL_USAGE = `Usage: eris socrates enrol <project> [--remove]

Enrol a Linear project in Socrates (an org admin's), so its review Epics and living docs start. Then
'eris socrates consult --project <name>' answers for it. With --remove, unenrol it.

  <project>  the Linear project's name (any case) or id; a name two projects share is refused
  --remove   unenrol the project instead

Prints 'enrolled <project>: <id> (<source>)' or 'unenrolled <project>: <id>', where <id> is the
Linear id the project resolved to. --output json prints the receipt {project, enrolled, source,
contract_version}.

Sign in first with 'eris login'.
`;

export const ASSETS_USAGE = `Usage: eris socrates settings assets <project> [--repo <owner/name>]... [--package <pkg>]...
                                   [--url <https://...>]... [--surface <kind>]...

Bind the repos, packages, URLs and surfaces an enrolled project owns (an org admin's), so
'eris socrates scope' lists them. With no list flag, print what an active project has bound.

  <project>            the enrolled project's name or Linear id
  --repo <owner/name>  a GitHub repo, not a URL
  --package <pkg>      a published package name, scoped or not
  --url <https://...>  a live https URL, without credentials
  --surface <kind>     a kind of surface, such as docs, dash or mcp

Each flag repeats, up to 50 times. The values given replace that list whole; a list whose flag is
not given keeps what it holds. The dash empties a list.

--output json prints {project, repos, packages, urls, surfaces, contract_version}, where project is
the Linear id.

Sign in first with 'eris login'.
`;

export const SCOPE_USAGE = `Usage: eris socrates scope

List every project actively enrolled in Socrates, with the repos, packages, URLs and surfaces bound
to it. Graduated and unenrolled projects, and those closed in Linear, are left out. An org admin
binds them with 'eris socrates settings assets'.

--output json prints {canon_hash, projects: [{id, name, team_id, repos, packages, urls, surfaces,
canon_hash}], contract_version}. A canon_hash is absent when no Canon doc is chosen, and a team_id
until the server has read the project from Linear.

Sign in first with 'eris login'.
`;

export const HEALTH_USAGE = `Usage: eris socrates settings health

Print the org's Socrates health: the install state and any missing labels, the last webhook
delivery, the last reconcile, and writes that are stuck. The install line is followed by the Linear
scopes the install holds: not checked yet, all granted, or the missing ones.

--output json prints {health: {install, webhook, reconcile, stuck}, contract_version}; install
carries scopes ({granted, missing}, or null when unread).

Sign in first with 'eris login'.
`;

export const USAGE_USAGE = `Usage: eris socrates settings usage

Print usage that costs no credit over the server's window: entries by state, accept and reject
rates, and classifications with their overrides.

--output json prints {usage, contract_version}.

Sign in first with 'eris login'.
`;

export const DETAIL_USAGE = `Usage: eris socrates settings detail

Print what the settings panels do not: how many review Epics are open across the org, the state of
the Socrates labels in Linear, each project whose review Epics file on a chosen team, the enrolled
projects the Linear app cannot read, and whether the stored policy was reset to defaults because it
does not fit the current rubric.

Projects and teams are shown by Linear id; 'eris --output json socrates settings enrolment' lists
each project's id with its name.

--output json prints {open_epics, labels: {state, missing}, projects: [{id, override: {id} | null}],
unreadable_projects, policy_reset: {stored_rubric_version, current_rubric_version} | null,
open_epic_items?, recent_auto_harmonized?}.

Sign in first with 'eris login'.
`;

export const TEAMS_USAGE = `Usage: eris socrates settings teams <project-id>

List the Linear teams an enrolled project's review Epics can file on, and mark the one the next review
Epic files on with where that came from (override, lead or first). To choose another, an org admin
runs 'eris socrates settings team <team> --project <name>'.

  <project-id>  the Linear project's id, not its name; 'eris --output json socrates settings enrolment'
                lists each enrolled project's id and name

Prints '<key> <team id>' per team, the filing team's line ending '(files here, <source>)'.
--output json prints {teams: [{id, key}], filing_team: {id, key, source}}.

Sign in first with 'eris login'.
`;

export const CANON_USAGE = `Usage: eris socrates settings canon [--team <key|id>] [--doc <id> | --clear]

Show which Linear documents are the Canon, or choose one (an org admin's): the org's, or with --team
one Linear team's. A bare 'settings canon' lists the org's Canon and every team's. 'eris socrates
consult --canon' reads them afterwards, a project's team Canon first and then the org's.

  --team <key|id>  the Linear team whose Canon to show, choose or clear; omit it for the org's
  --doc <id>       the Linear document id to use as Canon; it must belong to a Linear team or project
  --clear          remove the choice

Prints 'canon: <id>' for the org and 'team <KEY>: <id>' for each team, with '(pin failed)' after a
Canon whose Team Home pin did not land.

--output json prints {canon: {doc_id, pinned?, teams?: [{team: {id, key}, doc_id, pinned, updated_at}]},
contract_version}; with --doc or --clear, the saved receipt {rubric_version, policy_version,
policy_hash, policy, canon_doc_id, team_canon?: {team, doc_id, url?, pinned?}, contract_version}.

Sign in first with 'eris login'.
`;

const READ_ROUTE_MISSING = `this endpoint does not serve ${SOCRATES_ROUTES.settings.path}: update the server, or check the url points at a Socrates endpoint`;

const readFix = (status: number): string | undefined => (status === 404 ? "this org has no Socrates settings yet: enrol a project first" : undefined);
const badReadFix = (status: number): string | undefined => (status === 404 || status === 405 ? READ_ROUTE_MISSING : undefined);

export const writeFix = (status: number): string | undefined => {
  if (status === 403) return "ask an org admin to run this command";
  if (status === 409) return "the settings changed since they were read: run the command again";
  if (status === 422) return "fix the value the detail names, then run the command again";
  return undefined;
};
export const badWriteFix = (path: string) => (status: number): string | undefined => (status === 404 || status === 405 ? `this endpoint does not serve ${path}: update the server, or check the url points at a Socrates endpoint` : undefined);

/** The read model, with a refusal printed as a failure block. */
export async function readSettings(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint): Promise<SocratesSettingsResult> {
  return postSocrates(ctx, deps, endpoint, { method: "GET", path: SOCRATES_ROUTES.settings.path, query: {}, decoder: SocratesSettingsResponse, subject: "the settings read", refusalFix: readFix, badResponseFix: badReadFix });
}

const when = (iso: string | null): string => (iso === null ? "never" : printable(iso));
const onOff = (b: boolean): string => (b ? "on" : "off");
const pct = (r: number | null): string => (r === null ? "-" : `${Math.round(r * 1000) / 10}%`);
export const json = (ctx: VerbContext, value: unknown): number => (ctx.stdout.write(`${JSON.stringify(value)}\n`), 0);

const enrolFix = (status: number, problem: SocratesProblem): string | undefined => {
  if (status === 403) return "ask an org admin to run this command";
  if (status === 404) return problem.code === "linear_ref_not_found" ? "check the project's name in Linear, or pass its id" : "pass the id of a project the Linear app can read";
  if (status === 409 && problem.code === "linear_ref_ambiguous") {
    const candidates = problem.candidates ?? [];
    return candidates.length === 0 ? "pass the project's id" : `run it again with one project's id: ${candidates.map((c) => `${printable(c.id)} (${printable(c.name)})`).join(", ")}`;
  }
  if (status === 409 && problem.code === "linear_disconnected") return "an org admin reconnects Linear from the dashboard, then run the command again";
  return undefined;
};

/** The enrol or unenrol write both verbs share. */
async function writeEnrolment(project: string, enrolled: boolean, usage: string, ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const parsed = decode(SocratesSettingsEnrolmentRequest, { schema_version: SOCRATES_CONTRACT_VERSION, project, enrolled });
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a project name or id: ${printable(parsed.issues.map((i) => i.message).join(", "))}`, usage);
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the project's name or id; this check cannot be overridden");
  const receipt = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    path: SOCRATES_ROUTES.settings_enrolment.path,
    method: "PUT",
    body: parsed.value,
    decoder: SocratesSettingsEnrolmentResponse,
    subject: "the enrolment change",
    refusalFix: enrolFix,
    ambiguousFails: true,
    badResponseFix: badWriteFix(SOCRATES_ROUTES.settings_enrolment.path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  ctx.stdout.write(receipt.enrolled ? `enrolled ${printable(project)}: ${printable(receipt.project)} (${receipt.source ?? "-"})\n` : `unenrolled ${printable(project)}: ${printable(receipt.project)}\n`);
  return 0;
}

/** `settings enrolment`: the list, or with a <project> the write. */
export async function runEnrolment(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings enrolment", args, ctx, { help: ENROLMENT_USAGE });
  if (a === null) return 0;
  const [project] = a.pos;
  if (project !== undefined) return writeEnrolment(project, a.flags["--remove"] !== true, "eris socrates settings enrolment <project> [--remove]", ctx, deps);
  if (a.flags["--remove"] === true) fail(ctx, "socrates-flag-required", "--remove needs a <project>", "eris socrates settings enrolment <project> --remove");
  const r = await readSettings(ctx, deps, await socratesEndpoint(ctx, deps));
  if (ctx.format === "json") return json(ctx, { projects: r.enrolment.projects, contract_version: r.contract_version });
  const rows = r.enrolment.projects;
  ctx.stdout.write(rows.length === 0 ? "no projects are enrolled\n" : `${rows.map((p) => `${printable(p.name ?? p.id)} (${p.source}) ${p.url === null ? "-" : printable(p.url)}`).join("\n")}\n`);
  if (rows.some((p) => p.source === "stub")) ctx.stdout.write(`${STUB_NOTE}\n`);
  return 0;
}

/** What the source in an enrolment line means: the stub is a full enrolment, kept in Socrates rather than on a Linear label. */
const STUB_NOTE = "(stub) means Socrates itself holds the enrolment (set in the dash or with 'eris socrates enrol'), not a 'Socrates › Enrolled' label on the Linear project. The project is enrolled: nothing more is needed. (label) is the label form.";

/** `settings projects`: every readable Linear project, enrolled or not. */
export async function runProjects(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  if (readArgs(plugin.rows, "socrates settings projects", args, ctx, { help: PROJECTS_USAGE }) === null) return 0;
  const r = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "GET",
    path: SOCRATES_ROUTES.settings_projects.path,
    query: {},
    decoder: SocratesSettingsProjectsResponse,
    subject: "the projects list",
    refusalFix: (status, problem) =>
      status === 403 && problem.code === "admin_required"
        ? "ask an org admin to run this command"
        : status === 409 && problem.code === "linear_disconnected"
          ? "an org admin reconnects Linear from the dashboard, then run the command again"
          : undefined,
    badResponseFix: badWriteFix(SOCRATES_ROUTES.settings_projects.path),
  });
  if (ctx.format === "json") return json(ctx, r);
  if (r.projects.length === 0) {
    ctx.stdout.write("no Linear projects are readable to Socrates\n");
    return 0;
  }
  const state = (p: (typeof r.projects)[number]): string => (p.enrolled ? `enrolled, ${p.source ?? "-"}` : "not enrolled");
  ctx.stdout.write(`${r.projects.map((p) => `${printable(p.name)} ${printable(p.id)} (${state(p)}${p.readable ? "" : ", unreadable"}) ${p.url === null ? "-" : printable(p.url)}`).join("\n")}\n`);
  if (r.projects.some((p) => !p.enrolled)) ctx.stdout.write("enrol one with: eris socrates enrol <project>\n");
  return 0;
}

/** `enrol <project>`. */
export async function runEnrol(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates enrol", args, ctx, { help: ENROL_USAGE });
  if (a === null) return 0;
  const [project] = a.pos;
  if (project === undefined) fail(ctx, "socrates-flag-required", "missing <project>", "eris socrates enrol <project> [--remove]");
  return writeEnrolment(project, a.flags["--remove"] !== true, "eris socrates enrol <project> [--remove]", ctx, deps);
}

const ASSET_FLAGS = { repos: "--repo", packages: "--package", urls: "--url", surfaces: "--surface" } as const satisfies Record<keyof SocratesProjectAssets, string>;
const ASSET_LISTS = Object.keys(ASSET_FLAGS) as (keyof SocratesProjectAssets)[];
const ASSETS_FIX = "eris socrates settings assets <project> [--repo <owner/name>]... [--package <pkg>]... [--url <https://...>]... [--surface <kind>]...";

const assetLines = (a: SocratesProjectAssets): string[] => ASSET_LISTS.map((k) => `  ${k}: ${a[k].length === 0 ? "none" : a[k].map(printable).join(", ")}`);

async function readScope(ctx: VerbContext, deps: SocratesDeps): Promise<SocratesScopeResult> {
  const { path } = SOCRATES_SCOPE_ROUTES.scope;
  return postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "GET",
    path,
    query: {},
    decoder: SocratesScopeResponse,
    subject: "the scope read",
    refusalFix: badWriteFix(path),
    badResponseFix: badWriteFix(path),
  });
}

/** `settings assets <project>`: the write, or with no list flag the read. */
export async function runAssets(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings assets", args, ctx, { help: ASSETS_USAGE });
  if (a === null) return 0;
  const [project] = a.pos;
  if (project === undefined) fail(ctx, "socrates-flag-required", "missing <project>", ASSETS_FIX);
  const lists = Object.fromEntries(ASSET_LISTS.flatMap((k) => (a.flags[ASSET_FLAGS[k]].length === 0 ? [] : [[k, a.flags[ASSET_FLAGS[k]]]])));
  const show = (name: string, r: SocratesProjectAssets & { readonly project: string; readonly contract_version: string }): number => {
    if (ctx.format === "json") return json(ctx, r);
    ctx.stdout.write(`${[`${printable(name)} ${printable(r.project)}`, ...assetLines(r)].join("\n")}\n`);
    return 0;
  };

  if (Object.keys(lists).length === 0) {
    const scope = await readScope(ctx, deps);
    const named = scope.projects.filter((p) => p.id === project || p.name.toLowerCase() === project.trim().toLowerCase());
    const [only] = named;
    if (only === undefined) fail(ctx, "socrates-flag-required", `no active project is named '${shownWord(project)}'`, "run 'eris socrates scope' for the active projects; a graduated project, or one closed in Linear, is not listed");
    if (named.length > 1) fail(ctx, "socrates-flag-required", `more than one active project is named '${shownWord(project)}'`, `pass one project's id: ${named.map((p) => printable(p.id)).join(", ")}`);
    const { repos, packages, urls, surfaces } = only;
    return show(only.name, { project: only.id, repos, packages, urls, surfaces, contract_version: scope.contract_version });
  }

  const parsed = decode(SocratesSettingsAssetsRequest, { schema_version: SOCRATES_CONTRACT_VERSION, project, ...lists });
  if (!parsed.ok) {
    const why = parsed.issues.map((i) => {
      const [list, at] = i.path;
      const flag = ASSET_LISTS.find((k) => k === list);
      return `${flag === undefined ? "<project>" : ASSET_FLAGS[flag]}${typeof at === "number" ? ` (number ${at + 1})` : ""} ${i.message}`;
    });
    fail(ctx, "socrates-flag-required", printable(why.join("; ")), ASSETS_FIX);
  }
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "remove it from the value; this check cannot be overridden");
  const { path } = SOCRATES_SCOPE_ROUTES.settings_assets;
  const receipt = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    path,
    method: "PUT",
    body: parsed.value,
    decoder: SocratesSettingsAssetsResponse,
    subject: "the assets change",
    refusalFix: (status) => {
      if (status === 403) return "ask an org admin to run this command";
      if (status === 404) return `pass one of the enrolled projects the detail lists; if it lists none, the server does not serve ${path}: update it`;
      return undefined;
    },
    badResponseFix: badWriteFix(path),
  });
  return show(project, receipt);
}

/** `scope`. */
export async function runScope(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  if (readArgs(plugin.rows, "socrates scope", args, ctx, { help: SCOPE_USAGE }) === null) return 0;
  const r = await readScope(ctx, deps);
  if (ctx.format === "json") return json(ctx, r);
  ctx.stdout.write(r.projects.length === 0 ? "no projects are actively enrolled\n" : `${r.projects.flatMap((p) => [`${printable(p.name)} ${printable(p.id)}`, ...assetLines(p)]).join("\n")}\n`);
  return 0;
}

/** The Linear scopes row, in the dash Health panel's three states: unread, none missing, or what is missing and the fix. */
function scopesLine(scopes: { readonly granted: readonly string[]; readonly missing: readonly string[] } | null): string {
  if (scopes === null) return "linear scopes: not checked yet";
  if (scopes.missing.length === 0) return scopes.granted.length === 0 ? "linear scopes: all granted" : `linear scopes: all granted (${scopes.granted.map(printable).join(", ")})`;
  return `linear scopes: ${scopes.missing.length} missing (${scopes.missing.map(printable).join(", ")}); a Linear workspace admin can re-install the app to grant them`;
}

/** What a `needs_labels` install means and the next step: no verb creates the labels, and nothing waits on them. */
const NEEDS_LABELS_FIX = "fix: Linear did not let Socrates create the labels above, so review Epics file without them. Enrolment is unaffected ('eris socrates settings projects' lists what can be enrolled, 'eris socrates enrol <project>' enrols one). Socrates retries daily; to add them sooner, an org admin creates them in Linear (Settings > Labels).";

/** `settings health`. */
export async function runHealth(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  if (readArgs(plugin.rows, "socrates settings health", args, ctx, { help: HEALTH_USAGE }) === null) return 0;
  const r = await readSettings(ctx, deps, await socratesEndpoint(ctx, deps));
  const h = r.health;
  const scopes = h.install.scopes ?? null;
  if (ctx.format === "json") return json(ctx, { health: { ...h, install: { ...h.install, scopes } }, contract_version: r.contract_version });
  const labels = h.install.missing_labels.length === 0 ? "" : `; missing labels: ${h.install.missing_labels.map(printable).join(", ")}`;
  ctx.stdout.write(
    [
      `install: ${h.install.state ?? "unknown"}${labels} (checked ${when(h.install.checked_at)})`,
      ...(h.install.state === "needs_labels" ? [NEEDS_LABELS_FIX] : []),
      scopesLine(scopes),
      `webhook: last delivery ${when(h.webhook.last_delivery_at)}`,
      `reconcile: last ${when(h.reconcile.last_at)}, watermark ${when(h.reconcile.watermark)}`,
      `stuck: ${h.stuck.retrying_writes} retrying write(s)${h.stuck.oldest_retrying_at === null ? "" : ` (oldest ${printable(h.stuck.oldest_retrying_at)})`}, ${h.stuck.refused_entries} refused entr${h.stuck.refused_entries === 1 ? "y" : "ies"}`,
    ].join("\n") + "\n",
  );
  return 0;
}

/** `settings usage`. */
export async function runUsage(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  if (readArgs(plugin.rows, "socrates settings usage", args, ctx, { help: USAGE_USAGE }) === null) return 0;
  const r = await readSettings(ctx, deps, await socratesEndpoint(ctx, deps));
  if (ctx.format === "json") return json(ctx, { usage: r.usage, contract_version: r.contract_version });
  const u = r.usage;
  const e = u.entries;
  ctx.stdout.write(
    [
      `last ${u.window_days} days`,
      `entries: ${e.total} (pending ${e.pending}, filed ${e.filed}, resolved ${e.resolved}, rejected ${e.rejected}, needs input ${e.needs_input})`,
      `accept rate: ${pct(u.accept_rate)}, reject rate: ${pct(u.reject_rate)}`,
      `classifications: ${u.classifications.total} (passed ${u.classifications.passed}, failed ${u.classifications.failed}, overridden ${u.classifications.overridden}), ${u.classifications.overrides} override(s)`,
    ].join("\n") + "\n",
  );
  return 0;
}

/** `settings detail`. */
export async function runDetail(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  if (readArgs(plugin.rows, "socrates settings detail", args, ctx, { help: DETAIL_USAGE }) === null) return 0;
  const { path } = SOCRATES_READ_ROUTES.settings_detail;
  const r = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "GET",
    path,
    query: {},
    decoder: SocratesSettingsDetailResponse,
    subject: "the settings detail read",
    badResponseFix: badWriteFix(path),
  });
  if (ctx.format === "json") return json(ctx, r);
  const overrides = r.projects.flatMap((p) => (p.override === null ? [] : [`  ${printable(p.id)} files on team ${printable(p.override.id)}`]));
  const openItems = (r.open_epic_items ?? []).map(
    (e) => `  ${printable(e.identifier)}  ${printable(e.project_name ?? e.project_id)}  ${e.open_children} open  ${e.url === null ? "-" : printable(e.url)}`,
  );
  const recentItems = (r.recent_auto_harmonized ?? []).map(
    (item) => `  ${printable(item.entry_id)} (${printable(item.candidate_id)}) ${printable(item.title)} [${printable(item.project_name ?? item.project_id)}] (${printable(item.auto_harmonized_at)})`,
  );
  const reset = r.policy_reset;
  ctx.stdout.write(
    [
      `open review Epics: ${r.open_epics}`,
      ...openItems,
      `labels: ${r.labels.state ?? "not checked yet"}${r.labels.missing.length === 0 ? "" : `; missing: ${r.labels.missing.map(printable).join(", ")}`}`,
      `filing-team overrides: ${overrides.length} of ${r.projects.length} enrolled project(s)`,
      ...overrides,
      `unreadable projects: ${r.unreadable_projects.length === 0 ? "none" : `${r.unreadable_projects.map(printable).join(", ")} (the Linear app cannot see their team, so their docs are not written)`}`,
      reset === null ? "policy: fits the current rubric" : `policy: gates and threshold were reset to defaults: the stored policy (${printable(reset.stored_rubric_version)}) does not fit ${printable(reset.current_rubric_version)}; an org admin saves one with 'eris socrates settings policy' to clear this`,
      ...(recentItems.length === 0 ? [] : [`recently auto-harmonized: ${recentItems.length}`, ...recentItems]),
    ].join("\n") + "\n",
  );
  return 0;
}

const PROJECT_IDS_FIX = "pass an enrolled project's Linear id: 'eris --output json socrates settings enrolment' lists each id with its name";

/** `settings teams <project-id>`. */
export async function runTeams(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings teams", args, ctx, { help: TEAMS_USAGE });
  if (a === null) return 0;
  const [project] = a.pos;
  if (project === undefined) fail(ctx, "socrates-flag-required", "missing <project-id>", PROJECT_IDS_FIX);
  const parsed = decode(SocratesProjectTeamsRequest, { project_id: project });
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a Linear project id: '${shownWord(project)}'`, PROJECT_IDS_FIX);
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the project's id; this check cannot be overridden");
  const r = await postSocrates(ctx, deps, await socratesEndpoint(ctx, deps), {
    method: "GET",
    path: SOCRATES_READ_ROUTES.project_teams.path.replace("{project_id}", parsed.value.project_id),
    query: {},
    decoder: SocratesProjectTeamsResponse,
    subject: "the project's teams read",
    refusalFix: (status) => (status === 404 ? PROJECT_IDS_FIX : undefined),
    badResponseFix: badWriteFix(SOCRATES_READ_ROUTES.project_teams.path),
  });
  if (ctx.format === "json") return json(ctx, r);
  const files = r.filing_team;
  const listed = r.teams.some((t) => t.id === files.id) ? r.teams : [...r.teams, files];
  ctx.stdout.write(`${listed.map((t) => `${printable(t.key)} ${printable(t.id)}${t.id === files.id ? ` (files here, ${files.source})` : ""}`).join("\n")}\n`);
  return 0;
}

// --- policy -----------------------------------------------------------------

interface Change {
  field: string;
  from: string | number | boolean;
  to: string | number | boolean;
}

/** Each place the draft differs from the served policy, in a stable order. */
function diffPolicy(from: Policy, to: Policy): Change[] {
  const out: Change[] = [];
  if (from.threshold !== to.threshold) out.push({ field: "threshold", from: from.threshold, to: to.threshold });
  for (const f of ["verbosity", "escalation", "reporting"] as const) if (from[f] !== to[f]) out.push({ field: f, from: from[f], to: to[f] });
  if (from.auto_resolve !== to.auto_resolve) out.push({ field: "auto_resolve", from: from.auto_resolve, to: to.auto_resolve });
  for (const [key, gate] of Object.entries(to.gates)) {
    const before = from.gates[key];
    if (before === undefined) continue;
    if (before.enabled !== gate.enabled) out.push({ field: `gate ${key}`, from: onOff(before.enabled), to: onOff(gate.enabled) });
    if (before.weight !== gate.weight) out.push({ field: `weight ${key}`, from: before.weight, to: gate.weight });
  }
  return out;
}

const changeLine = (c: Change): string => `${printable(c.field)}: ${typeof c.from === "boolean" ? onOff(c.from) : c.from} -> ${typeof c.to === "boolean" ? onOff(c.to) : c.to}`;

function showPolicy(view: SocratesSettingsResult["policy"]): string {
  const p = view.policy;
  const gates = Object.entries(p.gates).map(([key, g]) => `${printable(key)} ${onOff(g.enabled)} (weight ${g.weight})`);
  return `${[
    `policy v${view.version} (${view.source}, ${printable(view.rubric_version)}) hash ${view.policy_hash.slice(0, 12)}, updated ${when(view.updated_at)}`,
    `threshold: ${p.threshold}`,
    `verbosity: ${p.verbosity}`,
    `escalation: ${p.escalation}`,
    `auto_resolve: ${onOff(p.auto_resolve)}`,
    `reporting: ${p.reporting}`,
    `gates: ${gates.length === 0 ? "none" : gates.join(", ")}`,
  ].join("\n")}\n`;
}

const POLICY_FIX = "eris socrates settings policy [--threshold <n>] [--verbosity <v>] [--escalation <e>] [--reporting <r>] [--auto-resolve on|off] [--gate <key>=on|off] [--weight <key>=<n>] [--preview]";

/** `key=value` operands of a repeatable flag, each key one of the served gates. */
function gateOperands(ctx: VerbContext, flag: string, raw: unknown, served: Policy, value: (v: string) => unknown): [string, unknown][] {
  const list = Array.isArray(raw) ? (raw as string[]) : [];
  return list.map((item) => {
    const at = item.indexOf("=");
    const key = at < 0 ? "" : item.slice(0, at);
    const given = at < 0 ? "" : item.slice(at + 1);
    if (key === "" || given === "") fail(ctx, "socrates-flag-required", `${flag} takes <key>=<value>, not '${printable(item)}'`, POLICY_FIX);
    if (!Object.hasOwn(served.gates, key)) fail(ctx, "socrates-flag-required", `${flag}: '${printable(key)}' is not a gate of this policy`, `use one of: ${Object.keys(served.gates).map(printable).join(", ")}`);
    return [key, value(given)] as [string, unknown];
  });
}

/** The served policy with the flags applied; every value is checked through the contract's schema afterwards. */
function draftPolicy(ctx: VerbContext, served: Policy, flags: Record<string, unknown>): Policy {
  const draft: Record<string, unknown> = structuredClone(served);
  const threshold = flags["--threshold"];
  if (typeof threshold === "string") draft.threshold = threshold.trim() === "" ? Number.NaN : Number(threshold);
  for (const f of ["verbosity", "escalation", "reporting"] as const) {
    const v = flags[`--${f}`];
    if (typeof v === "string") draft[f] = v;
  }
  const auto = flags["--auto-resolve"];
  if (typeof auto === "string") {
    if (auto !== "on" && auto !== "off") fail(ctx, "socrates-flag-required", `--auto-resolve takes on or off, not '${printable(auto)}'`, POLICY_FIX);
    draft.auto_resolve = auto === "on";
  }
  const gates = draft.gates as Record<string, { enabled: boolean; weight: number }>;
  for (const [key, v] of gateOperands(ctx, "--gate", flags["--gate"], served, (s) => s)) {
    if (v !== "on" && v !== "off") fail(ctx, "socrates-flag-required", `--gate ${printable(key)} takes on or off, not '${printable(String(v))}'`, POLICY_FIX);
    gates[key]!.enabled = v === "on";
  }
  for (const [key, v] of gateOperands(ctx, "--weight", flags["--weight"], served, (s) => Number(s))) gates[key]!.weight = v as number;
  const parsed = decode(SocratesPolicy, draft);
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a valid policy: ${printable(parsed.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "))}`, POLICY_FIX);
  return parsed.value;
}

/** `settings policy`. */
export async function runPolicy(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings policy", args, ctx, { help: POLICY_USAGE });
  if (a === null) return 0;
  const flags = a.flags as Record<string, unknown>;
  const preview = flags["--preview"] === true;
  const edits = ["--threshold", "--verbosity", "--escalation", "--reporting", "--auto-resolve", "--gate", "--weight"].some((f) => (Array.isArray(flags[f]) ? (flags[f] as unknown[]).length > 0 : flags[f] !== undefined));
  if (preview && !edits) fail(ctx, "socrates-flag-required", "--preview needs a change to preview", POLICY_FIX);

  const endpoint = await socratesEndpoint(ctx, deps);
  const read = await readSettings(ctx, deps, endpoint);
  const view = read.policy;
  if (!edits) {
    if (ctx.format === "json") return json(ctx, { policy: view, contract_version: read.contract_version });
    ctx.stdout.write(showPolicy(view));
    return 0;
  }

  const draft = draftPolicy(ctx, view.policy, flags);
  const changes = diffPolicy(view.policy, draft);
  if (preview) {
    if (ctx.format === "json") return json(ctx, { preview: true, version: view.version, policy_hash: view.policy_hash, policy: view.policy, draft, changes, contract_version: read.contract_version });
    ctx.stdout.write(`${changes.length === 0 ? "no change: the draft equals the served policy" : changes.map(changeLine).join("\n")}\npreview: nothing was sent; the hash is assigned when the policy is saved\n`);
    return 0;
  }
  if (changes.length === 0) {
    if (ctx.format === "json") return json(ctx, { policy: view, contract_version: read.contract_version });
    ctx.stdout.write(`no change: policy v${view.version} stays at hash ${view.policy_hash.slice(0, 12)}\n`);
    return 0;
  }

  const parsed = decode(SocratesSettingsPolicyRequest, { schema_version: SOCRATES_CONTRACT_VERSION, rubric_version: view.rubric_version, policy: draft, expected_version: view.version });
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a valid policy request: ${printable(parsed.issues.map((i) => i.path.join(".")).join(", "))}`, POLICY_FIX);
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass policy values only; this check cannot be overridden");
  const receipt = await postSocrates(ctx, deps, endpoint, {
    path: SOCRATES_ROUTES.settings_policy.path,
    method: "PUT",
    body: parsed.value,
    decoder: SocratesSettingsWriteResponse,
    subject: "the policy change",
    refusalFix: writeFix,
    badResponseFix: badWriteFix(SOCRATES_ROUTES.settings_policy.path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  ctx.stdout.write(`${changes.map(changeLine).join("\n")}\nsaved policy v${receipt.policy_version}, hash ${receipt.policy_hash.slice(0, 12)}\n`);
  return 0;
}

// --- canon ------------------------------------------------------------------

const pinNote = (pinned: boolean | null | undefined): string => (pinned === false ? " (pin failed)" : "");

/** `settings canon`. */
export async function runCanon(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings canon", args, ctx, { help: CANON_USAGE });
  if (a === null) return 0;
  const doc = a.flags["--doc"];
  const clear = a.flags["--clear"] === true;
  const team = a.flags["--team"];
  const usage = "eris socrates settings canon [--team <key|id>] [--doc <id> | --clear]";
  if (doc !== undefined && clear) fail(ctx, "socrates-flag-required", "pass either --doc <id> or --clear, not both", usage);

  const endpoint = await socratesEndpoint(ctx, deps);
  if (doc === undefined && !clear) {
    const r = await readSettings(ctx, deps, endpoint);
    if (team !== undefined) {
      const bound = (r.canon.teams ?? []).find((t) => t.team.id === team || t.team.key.toLowerCase() === team.toLowerCase());
      if (ctx.format === "json") return json(ctx, { canon: { doc_id: r.canon.doc_id, teams: bound === undefined ? [] : [bound] }, contract_version: r.contract_version });
      ctx.stdout.write(bound === undefined ? `no Canon doc is chosen for team ${printable(team)}\n` : `team ${printable(bound.team.key)}: ${printable(bound.doc_id)}${pinNote(bound.pinned)}\n`);
      return 0;
    }
    if (ctx.format === "json") return json(ctx, { canon: r.canon, contract_version: r.contract_version });
    const lines = [r.canon.doc_id === null ? "no Canon doc is chosen" : `canon: ${printable(r.canon.doc_id)}${pinNote(r.canon.pinned)}`];
    for (const t of r.canon.teams ?? []) lines.push(`team ${printable(t.team.key)}: ${printable(t.doc_id)}${pinNote(t.pinned)}`);
    ctx.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  // Only a team write sends the newer version: a server that predates team Canons refuses it rather than storing the doc as the org's.
  const parsed = decode(SocratesSettingsCanonRequest, {
    schema_version: team === undefined ? SOCRATES_CONTRACT_VERSION : SOCRATES_TEAM_CANON_VERSION,
    doc: clear ? null : doc,
    ...(team === undefined ? {} : { team }),
  });
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a document id or team: ${printable(parsed.issues.map((i) => i.message).join(", "))}`, usage);
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the document's id; this check cannot be overridden");
  const receipt = await postSocrates(ctx, deps, endpoint, {
    path: SOCRATES_ROUTES.settings_canon.path,
    method: "PUT",
    body: parsed.value,
    decoder: SocratesSettingsWriteResponse,
    subject: "the Canon change",
    refusalFix: writeFix,
    badResponseFix: badWriteFix(SOCRATES_ROUTES.settings_canon.path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  if (team !== undefined) {
    const t = receipt.team_canon;
    const label = printable(t?.team.key ?? team);
    ctx.stdout.write(t?.doc_id == null ? `team ${label} canon cleared\n` : `team ${label}: ${printable(t.doc_id)}${pinNote(t.pinned)}\n`);
    return 0;
  }
  ctx.stdout.write(receipt.canon_doc_id === null ? "canon cleared\n" : `canon: ${printable(receipt.canon_doc_id)}\n`);
  return 0;
}
