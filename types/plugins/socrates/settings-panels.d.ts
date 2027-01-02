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
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps, type SocratesEndpoint } from "./client";
import { type SocratesSettingsResult } from "./socrates-contract.v1.verbs";
export declare const POLICY_USAGE = "Usage: eris socrates settings policy [--threshold <n>] [--verbosity <v>] [--escalation <e>]\n                                   [--reporting <r>] [--auto-resolve on|off]\n                                   [--gate <key>=on|off]... [--weight <key>=<n>]... [--preview]\n\nShow the org's scoring policy, or change it (an org admin's). With no flag it prints the served\npolicy; with a flag it saves the policy with that change as a new version, stamped with a new hash.\n\n  --threshold <n>        the score a candidate must reach\n  --verbosity <v>        spine, load_bearing, considered, chatty or everything\n  --escalation <e>       off, evidence or connected_repos\n  --reporting <r>        pulse, epic_comment or none\n  --auto-resolve on|off  whether a closed review Epic resolves its entries\n  --gate <key>=on|off    turn a gate on or off; <key> must be a gate the policy already has\n  --weight <key>=<n>     set a gate's weight\n  --preview              print what the change would alter and send nothing\n\nThe save carries the version that was read: when someone saved since, it is refused and nothing is\noverwritten; run the command again. A change that alters nothing is not sent.\n\n--output json prints the served view {policy: {rubric_version, version, source, policy_hash, policy,\nupdated_at}, contract_version}; with a flag, the saved receipt; with --preview, {preview: true,\nversion, policy_hash, policy, draft, changes: [{field, from, to}], contract_version}.\n\nSign in first with 'eris login'.\n";
export declare const ENROLMENT_USAGE = "Usage: eris socrates settings enrolment\n       eris socrates settings enrolment <project> [--remove]\n\nWith no <project>, list the projects enrolled in Socrates, how each was enrolled (label or stub) and\nits Linear link. With a <project>, enrol it (an org admin's), or with --remove unenrol it; this is\nthe same write as 'eris socrates enrol'.\n\n  <project>  the Linear project's name (any case) or id; a name two projects share is refused\n  --remove   unenrol the project instead\n\n--output json prints {projects: [{id, name, source, url}], contract_version}; with a <project>, the\nreceipt {project, enrolled, source, contract_version}, where project is the Linear id it resolved to.\n\nSign in first with 'eris login'.\n";
export declare const PROJECTS_USAGE = "Usage: eris socrates settings projects\n\nList the Linear projects Socrates can read, an org admin's: each with its Linear id and link and whether it is\nalready enrolled (and how, label or stub). Two projects can share a name: pass the id to 'enrol' then. To enrol one, run 'eris socrates enrol <project>' with its\nname or id.\n\n--output json prints {projects: [{id, name, url, enrolled, source, readable}], contract_version}; readable\nis false for an enrolled project the Linear app's project listing lacks.\n\nSign in first with 'eris login'.\n";
export declare const ENROL_USAGE = "Usage: eris socrates enrol <project> [--remove]\n\nEnrol a Linear project in Socrates (an org admin's), so its review Epics and living docs start. Then\n'eris socrates consult --project <name>' answers for it. With --remove, unenrol it.\n\n  <project>  the Linear project's name (any case) or id; a name two projects share is refused\n  --remove   unenrol the project instead\n\nPrints 'enrolled <project>: <id> (<source>)' or 'unenrolled <project>: <id>', where <id> is the\nLinear id the project resolved to. --output json prints the receipt {project, enrolled, source,\ncontract_version}.\n\nSign in first with 'eris login'.\n";
export declare const ASSETS_USAGE = "Usage: eris socrates settings assets <project> [--repo <owner/name>]... [--package <pkg>]...\n                                   [--url <https://...>]... [--surface <kind>]...\n\nBind the repos, packages, URLs and surfaces an enrolled project owns (an org admin's), so\n'eris socrates scope' lists them. With no list flag, print what an active project has bound.\n\n  <project>            the enrolled project's name or Linear id\n  --repo <owner/name>  a GitHub repo, not a URL\n  --package <pkg>      a published package name, scoped or not\n  --url <https://...>  a live https URL, without credentials\n  --surface <kind>     a kind of surface, such as docs, dash or mcp\n\nEach flag repeats, up to 50 times. The values given replace that list whole; a list whose flag is\nnot given keeps what it holds. The dash empties a list.\n\n--output json prints {project, repos, packages, urls, surfaces, contract_version}, where project is\nthe Linear id.\n\nSign in first with 'eris login'.\n";
export declare const SCOPE_USAGE = "Usage: eris socrates scope\n\nList every project actively enrolled in Socrates, with the repos, packages, URLs and surfaces bound\nto it. Graduated and unenrolled projects, and those closed in Linear, are left out. An org admin\nbinds them with 'eris socrates settings assets'.\n\n--output json prints {canon_hash, projects: [{id, name, team_id, repos, packages, urls, surfaces,\ncanon_hash}], contract_version}. A canon_hash is absent when no Canon doc is chosen, and a team_id\nuntil the server has read the project from Linear.\n\nSign in first with 'eris login'.\n";
export declare const HEALTH_USAGE = "Usage: eris socrates settings health\n\nPrint the org's Socrates health: the install state and any missing labels, the last webhook\ndelivery, the last reconcile, and writes that are stuck. The install line is followed by the Linear\nscopes the install holds: not checked yet, all granted, or the missing ones.\n\n--output json prints {health: {install, webhook, reconcile, stuck}, contract_version}; install\ncarries scopes ({granted, missing}, or null when unread).\n\nSign in first with 'eris login'.\n";
export declare const USAGE_USAGE = "Usage: eris socrates settings usage\n\nPrint usage that costs no credit over the server's window: entries by state, accept and reject\nrates, and classifications with their overrides.\n\n--output json prints {usage, contract_version}.\n\nSign in first with 'eris login'.\n";
export declare const DETAIL_USAGE = "Usage: eris socrates settings detail\n\nPrint what the settings panels do not: how many review Epics are open across the org, the state of\nthe Socrates labels in Linear, each project whose review Epics file on a chosen team, the enrolled\nprojects the Linear app cannot read, and whether the stored policy was reset to defaults because it\ndoes not fit the current rubric.\n\nProjects and teams are shown by Linear id; 'eris --output json socrates settings enrolment' lists\neach project's id with its name.\n\n--output json prints {open_epics, labels: {state, missing}, projects: [{id, override: {id} | null}],\nunreadable_projects, policy_reset: {stored_rubric_version, current_rubric_version} | null,\nopen_epic_items?, recent_auto_harmonized?}.\n\nSign in first with 'eris login'.\n";
export declare const TEAMS_USAGE = "Usage: eris socrates settings teams <project-id>\n\nList the Linear teams an enrolled project's review Epics can file on, and mark the one the next review\nEpic files on with where that came from (override, lead or first). To choose another, an org admin\nruns 'eris socrates settings team <team> --project <name>'.\n\n  <project-id>  the Linear project's id, not its name; 'eris --output json socrates settings enrolment'\n                lists each enrolled project's id and name\n\nPrints '<key> <team id>' per team, the filing team's line ending '(files here, <source>)'.\n--output json prints {teams: [{id, key}], filing_team: {id, key, source}}.\n\nSign in first with 'eris login'.\n";
export declare const CANON_USAGE = "Usage: eris socrates settings canon [--team <key|id>] [--doc <id> | --clear]\n\nShow which Linear documents are the Canon, or choose one (an org admin's): the org's, or with --team\none Linear team's. A bare 'settings canon' lists the org's Canon and every team's. 'eris socrates\nconsult --canon' reads them afterwards, a project's team Canon first and then the org's.\n\n  --team <key|id>  the Linear team whose Canon to show, choose or clear; omit it for the org's\n  --doc <id>       the Linear document id to use as Canon; it must belong to a Linear team or project\n  --clear          remove the choice\n\nPrints 'canon: <id>' for the org and 'team <KEY>: <id>' for each team, with '(pin failed)' after a\nCanon whose Team Home pin did not land.\n\n--output json prints {canon: {doc_id, pinned?, teams?: [{team: {id, key}, doc_id, pinned, updated_at}]},\ncontract_version}; with --doc or --clear, the saved receipt {rubric_version, policy_version,\npolicy_hash, policy, canon_doc_id, team_canon?: {team, doc_id, url?, pinned?}, contract_version}.\n\nSign in first with 'eris login'.\n";
export declare const writeFix: (status: number) => string | undefined;
export declare const badWriteFix: (path: string) => (status: number) => string | undefined;
/** The read model, with a refusal printed as a failure block. */
export declare function readSettings(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint): Promise<SocratesSettingsResult>;
export declare const json: (ctx: VerbContext, value: unknown) => number;
/** `settings enrolment`: the list, or with a <project> the write. */
export declare function runEnrolment(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings projects`: every readable Linear project, enrolled or not. */
export declare function runProjects(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `enrol <project>`. */
export declare function runEnrol(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings assets <project>`: the write, or with no list flag the read. */
export declare function runAssets(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `scope`. */
export declare function runScope(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings health`. */
export declare function runHealth(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings usage`. */
export declare function runUsage(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings detail`. */
export declare function runDetail(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings teams <project-id>`. */
export declare function runTeams(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings policy`. */
export declare function runPolicy(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
/** `settings canon`. */
export declare function runCanon(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
