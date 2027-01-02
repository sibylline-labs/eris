/**
 * settings.ts — `eris socrates settings team`, loaded only when `eris socrates
 * settings` dispatches (./submit.ts routes the group).
 *
 * Sets or clears the Linear team an enrolled project's review Epics file on, and
 * prints the receipt: the stored override and the team the next review Epic
 * files on, with where that came from (the override, the project's lead team, or
 * its first team). The server owns the choice and checks the caller is an org
 * admin; this verb names the team and nothing else.
 *
 * Invariants:
 *   - `<team>` and `--clear` are exclusive, and one of them is required.
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the
 *     body: a gitleaks hit refuses it (`socrates-secret-detected`).
 *   - The request body is `SocratesSettingsTeamRequest`'s parse; the reply is
 *     read only through `SocratesSettingsTeamResponse` (./client.ts owns the
 *     exchange).
 *   - The team is sent as typed (a key, name or id); the server resolves it
 *     and the verb holds no lookup table or Linear id.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const SETTINGS_USAGE = "Usage: eris socrates settings <command>\n\nCommands:\n  policy     Show the org's scoring policy, or change it (an org admin's); --preview shows a change first\n  harmonize  Show or change opt-in auto-harmonize and end-condition escalation settings (an org admin's)\n  enrolment  List the enrolled projects and their Linear links, or enrol one (or --remove it); enrolling is an org admin's\n  projects   List the Linear projects that can be enrolled, and which already are (an org admin's)\n  assets     Show or bind the repos, packages, URLs and surfaces an enrolled project owns (binding is an org admin's)\n  health     Print the install (with its Linear scopes), webhook, reconcile and stuck-write health\n  usage      Print the no-credit usage figures\n  detail     Print the open review Epics, label state, filing-team overrides and unreadable projects\n  canon      Show or choose the org's Canon doc (an org admin's)\n  doc        Show or bind a project's living-doc slot to an existing Linear document (binding is an org admin's)\n  team       Set or clear the Linear team a project's review Epics file on (an org admin's)\n  teams      List the Linear teams a project's review Epics can file on\n\n--output json prints each command's JSON form.\n\nRun 'eris socrates settings <command> --help' for its flags.\n";
export declare const TEAM_USAGE = "Usage: eris socrates settings team <team> [--project <name>]\n       eris socrates settings team --clear [--project <name>]\n\nSet the Linear team an enrolled project's review Epics, their entries and\ncarry-over Epics file on, or clear it so they file on the project's lead team\n(or its first team when it has none). Only an org admin may change it. The\nchange applies from the next review Epic: today's stays on its team.\n\nPrints 'files on <key> (<source>)', where <source> is override, lead or first.\n--output json prints {project, override: {id, key} | null, filing_team: {id,\nkey, source}, contract_version}.\n\n  <team>            the Linear team's key, name or id; it must be one of the project's teams\n  --clear           remove the override\n  --project <name>  the enrolled project; required when the org enrols several\n\nSign in first with 'eris login'.\n";
/** `eris socrates settings ...`: the group's usage, or its one verb. */
export declare function runSettings(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
