/**
 * The socrates plugin's manifest: `eris socrates submit`, `classify`,
 * `resolve`, `discover`, `consult`, `export-review`, `status`, `policy`, `evidence`, `enrol`,
 * `scope` and `settings` as registry rows plus a handler thunk (docs/dev/PLUGINS.md).
 *
 * No `product`: every install has the verbs, and the endpoint answers an
 * unentitled workspace with a subscribe link, which the verb prints.
 */
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly socrates: {
        readonly impl: "ts";
        readonly summary: "Send decision candidates to a Socrates endpoint";
    };
    readonly "socrates submit": {
        readonly summary: "Submit one candidate (a decision, practice, PRD or conflict) for review";
        readonly json: true;
        readonly usage: "--title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>] [--scope <text>] [--section <text>] [--evidence <text>] [--target <doc>] [--now] (--answer <question>=<answer>... [--override <gate>=<reason>]... | --unfit --hypothesis <text> [--evidence-file <path|->]) [--fragment <path>#L<x>[-L<y>]]... [--allow-redaction <class> --override-reason <text>]";
        readonly flags: readonly [{
            readonly name: "--kind";
            readonly takesValue: true;
            readonly valueName: "kind";
            readonly summary: "decision (default), practice, prd or conflict";
        }, {
            readonly name: "--title";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "The candidate's title: one line, 80 characters at most (66 for a prd)";
        }, {
            readonly name: "--statement";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "The candidate's statement, 4000 characters at most; a decision is one line";
        }, {
            readonly name: "--source";
            readonly takesValue: true;
            readonly valueName: "url";
            readonly summary: "An absolute http(s) link to where it was decided";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The project this belongs to, by name or id";
        }, {
            readonly name: "--scope";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "A one-line scope, such as repo or org";
        }, {
            readonly name: "--section";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "A one-line target section heading";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "A one-line evidence summary or fragment provenance";
        }, {
            readonly name: "--target";
            readonly takesValue: true;
            readonly valueName: "doc";
            readonly summary: "The living doc kind to write to (one_pager, lbd, ka, retro, canon, practices)";
        }, {
            readonly name: "--now";
            readonly takesValue: false;
            readonly summary: "File under today's review Epic straight away";
        }, {
            readonly name: "--answer";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "question>=<answer";
            readonly summary: "A rubric answer, one per question; stamps a decision or practice";
        }, {
            readonly name: "--override";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "gate>=<reason";
            readonly summary: "Bypass a rejecting gate, with a one-line reason";
        }, {
            readonly name: "--allow-redaction";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "class";
            readonly summary: "Send what this redaction class matched as written";
        }, {
            readonly name: "--override-reason";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Why the allowed redaction match is not a secret";
        }, {
            readonly name: "--unfit";
            readonly takesValue: false;
            readonly summary: "Send a decision the rubric cannot express as a hypothesis plus evidence";
        }, {
            readonly name: "--hypothesis";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What you think the decision is, 1000 characters at most (with --unfit)";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "A JSON array of evidence entries, or - for stdin (with --unfit)";
        }, {
            readonly name: "--fragment";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: "Send lines of a committed file as an evidence fragment";
        }];
    };
    readonly "socrates classify": {
        readonly summary: "Score one candidate's rubric answers locally and print the verdict";
        readonly json: true;
        readonly usage: "(--title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>] --answer <question>=<answer>... | --request <json>) [--override <gate>=<reason>]...";
        readonly flags: readonly [{
            readonly name: "--kind";
            readonly takesValue: true;
            readonly valueName: "kind";
            readonly summary: "decision, practice, prd or conflict";
        }, {
            readonly name: "--title";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "The candidate's title: one line, 80 characters at most (66 for a prd)";
        }, {
            readonly name: "--statement";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "The candidate's statement; a decision is one line";
        }, {
            readonly name: "--source";
            readonly takesValue: true;
            readonly valueName: "url";
            readonly summary: "An absolute http(s) link to where it was decided";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The project this belongs to, by name or id";
        }, {
            readonly name: "--answer";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "question>=<answer";
            readonly summary: "A rubric answer, one per question, from what you observed";
        }, {
            readonly name: "--override";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "gate>=<reason";
            readonly summary: "Bypass a rejecting gate, with a one-line reason";
        }, {
            readonly name: "--request";
            readonly takesValue: true;
            readonly valueName: "json";
            readonly summary: "The whole candidate and its answers as JSON, instead of the flags";
        }];
    };
    readonly "socrates resolve": {
        readonly summary: "Resolve a closed review Epic, or every closed one when none is named, and print what it did";
        readonly json: true;
        readonly pos: readonly ["epic?"];
        readonly usage: "[<epic> [--amend <child>=<path>]...]";
        readonly flags: readonly [{
            readonly name: "--amend";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "child>=<path";
            readonly summary: "Edit a Done child from a JSON file before it is written";
        }];
    };
    readonly "socrates harmonize": {
        readonly summary: "Auto-apply clean single-project decisions and carry over exceptions (an org admin's)";
        readonly json: true;
        readonly usage: "[--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>] [--timeout <seconds>]";
        readonly flags: readonly [{
            readonly name: "--epic";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "Sweep only this review Epic (identifier or id)";
        }, {
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: "Apply clean entries immediately without waiting for the veto window";
        }, {
            readonly name: "--filter-nfr-conflicts";
            readonly takesValue: false;
            readonly summary: "Dismiss compliance-only NFR conflict cards during the sweep";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Maximum open Epics to scan in an org-wide sweep (1-50)";
        }, {
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly valueName: "seconds";
            readonly summary: "How long to wait for the sweep to answer (1-900, default 30)";
        }];
    };
    readonly "socrates revert": {
        readonly summary: "Supersede a previously applied living-doc entry and post a revert receipt (an org admin's)";
        readonly json: true;
        readonly usage: "(--candidate <id> | --entry <id>) [--reason <text>]";
        readonly flags: readonly [{
            readonly name: "--candidate";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The candidate id to revert";
        }, {
            readonly name: "--entry";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The living-doc entry id to revert (pass --candidate if ambiguous)";
        }, {
            readonly name: "--reason";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Optional reason recorded on the superseded entry (<= 500 chars)";
        }];
    };
    readonly "socrates settings": {
        readonly summary: "Read and change the org's Socrates settings (policy, harmonize, enrolment, assets, health, usage, Canon, team)";
    };
    readonly "socrates settings harmonize": {
        readonly summary: "Show or change opt-in auto-harmonize and end-condition escalation settings (an org admin's)";
        readonly json: true;
        readonly usage: "[--auto on|off] [--veto-hours <n>] [--source-comment on|off] [--exception-card on|off] [--operator-ask on|off]";
        readonly flags: readonly [{
            readonly name: "--auto";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: "Turn nightly exception-only auto-harmonize on or off";
        }, {
            readonly name: "--veto-hours";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Hours a review Epic waits before clean entries auto-apply (1-168)";
        }, {
            readonly name: "--source-comment";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: "Comment on the source issue on an end-condition rejection";
        }, {
            readonly name: "--exception-card";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: "File a needs-input Exception sub-issue on an end-condition rejection";
        }, {
            readonly name: "--operator-ask";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: "Raise an Operator Ask on an end-condition rejection";
        }];
    };
    readonly "socrates settings team": {
        readonly summary: "Set or clear the Linear team a project's review Epics file on (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["team?"];
        readonly usage: "<team> [--project <name>] | --clear [--project <name>]";
        readonly flags: readonly [{
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The enrolled project; required when the org enrols several";
        }, {
            readonly name: "--clear";
            readonly takesValue: false;
            readonly summary: "Remove the override";
        }];
    };
    readonly "socrates settings policy": {
        readonly summary: "Show the org's scoring policy, or change it (an org admin's), with a preview";
        readonly json: true;
        readonly usage: "[--threshold <n>] [--verbosity <v>] [--escalation <e>] [--reporting <r>] [--auto-resolve on|off] [--gate <key>=on|off]... [--weight <key>=<n>]... [--preview]";
        readonly flags: readonly [{
            readonly name: "--threshold";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The score a candidate must reach";
        }, {
            readonly name: "--verbosity";
            readonly takesValue: true;
            readonly valueName: "v";
            readonly summary: "spine, load_bearing, considered, chatty or everything";
        }, {
            readonly name: "--escalation";
            readonly takesValue: true;
            readonly valueName: "e";
            readonly summary: "off, evidence or connected_repos";
        }, {
            readonly name: "--reporting";
            readonly takesValue: true;
            readonly valueName: "r";
            readonly summary: "pulse, epic_comment or none";
        }, {
            readonly name: "--auto-resolve";
            readonly takesValue: true;
            readonly summary: "Whether a closed review Epic resolves its entries";
        }, {
            readonly name: "--gate";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: "Turn a gate the policy already has on or off";
        }, {
            readonly name: "--weight";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "key>=<n";
            readonly summary: "Set a gate's weight";
        }, {
            readonly name: "--preview";
            readonly takesValue: false;
            readonly summary: "Print what the change would alter and send nothing";
        }];
    };
    readonly "socrates settings enrolment": {
        readonly summary: "List the enrolled projects and their Linear links, or enrol or unenrol one (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["project?"];
        readonly usage: "[<project> [--remove]]";
        readonly flags: readonly [{
            readonly name: "--remove";
            readonly takesValue: false;
            readonly summary: "Unenrol the project instead";
        }];
    };
    readonly "socrates settings projects": {
        readonly summary: "List the Linear projects that can be enrolled, and which already are (an org admin's)";
        readonly json: true;
        readonly usage: "";
    };
    readonly "socrates settings assets": {
        readonly summary: "Show the repos, packages, URLs and surfaces an enrolled project owns, or bind them (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["project?"];
        readonly usage: "<project> [--repo <owner/name>]... [--package <pkg>]... [--url <https://...>]... [--surface <kind>]...";
        readonly flags: readonly [{
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A GitHub repo; those given replace the list";
        }, {
            readonly name: "--package";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "pkg";
            readonly summary: "A published package; those given replace the list";
        }, {
            readonly name: "--url";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "https://...";
            readonly summary: "A live https URL; those given replace the list";
        }, {
            readonly name: "--surface";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "kind";
            readonly summary: "A surface kind, such as docs or mcp; those given replace the list";
        }];
    };
    readonly "socrates scope": {
        readonly summary: "List the actively enrolled projects with their repos, packages, URLs and surfaces";
        readonly json: true;
        readonly usage: "";
    };
    readonly "socrates enrol": {
        readonly summary: "Enrol a Linear project in Socrates (an org admin's), or unenrol it with --remove";
        readonly json: true;
        readonly pos: readonly ["project?"];
        readonly usage: "<project> [--remove]";
        readonly flags: readonly [{
            readonly name: "--remove";
            readonly takesValue: false;
            readonly summary: "Unenrol the project instead";
        }];
    };
    readonly "socrates settings health": {
        readonly summary: "Print the install (with its Linear scopes), webhook, reconcile and stuck-write health";
        readonly json: true;
        readonly usage: "";
    };
    readonly "socrates settings usage": {
        readonly summary: "Print the no-credit usage figures: entries, accept and reject rates, overrides";
        readonly json: true;
        readonly usage: "";
    };
    readonly "socrates settings detail": {
        readonly summary: "Print the open review Epics, label state, filing-team overrides, unreadable projects and policy reset";
        readonly json: true;
        readonly usage: "";
    };
    readonly "socrates settings teams": {
        readonly summary: "List the Linear teams a project's review Epics can file on, and the one they file on now";
        readonly json: true;
        readonly pos: readonly ["project-id?"];
        readonly usage: "<project-id>";
    };
    readonly "socrates settings canon": {
        readonly summary: "Show or choose the org's Canon doc, or with --team a Linear team's (an org admin's)";
        readonly json: true;
        readonly usage: "[--team <key|id>] [--doc <id> | --clear]";
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "key|id";
            readonly summary: "The Linear team whose Canon to show, choose or clear";
        }, {
            readonly name: "--doc";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The Linear document id to use as Canon";
        }, {
            readonly name: "--clear";
            readonly takesValue: false;
            readonly summary: "Remove the choice";
        }];
    };
    readonly "socrates settings doc": {
        readonly summary: "Show or bind a project's living-doc slot to an existing Linear document, with an optional entry-ID prefix (binding is an org admin's)";
        readonly json: true;
        readonly pos: readonly ["slot?"];
        readonly usage: "[<slot> --doc <id> [--prefix <KEY>] | <slot> --clear] [--project <name>]";
        readonly flags: readonly [{
            readonly name: "--doc";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The Linear document id to bind the slot to";
        }, {
            readonly name: "--prefix";
            readonly takesValue: true;
            readonly valueName: "KEY";
            readonly summary: "The entry-ID key new entries carry, such as PLAT; the project's initials when omitted";
        }, {
            readonly name: "--clear";
            readonly takesValue: false;
            readonly summary: "Remove the binding";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The enrolled project; required when the org enrols several";
        }];
    };
    readonly "socrates discover": {
        readonly summary: "List the commits in this repo since the processed-source cursor";
        readonly json: true;
        readonly usage: "[--since <rev>] [--limit <n>] | --advance <rev>";
        readonly flags: readonly [{
            readonly name: "--since";
            readonly takesValue: true;
            readonly valueName: "rev";
            readonly summary: "List after this commit instead of the cursor; the cursor stays";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "List at most n commits";
        }, {
            readonly name: "--advance";
            readonly takesValue: true;
            readonly valueName: "rev";
            readonly summary: "Move the cursor forward to this commit once its sources are processed";
        }];
    };
    readonly "socrates dream": {
        readonly summary: "Audit the org's Canon and propose entries to retire, demote or fold (an org admin's); a dry run unless --apply";
        readonly json: true;
        readonly usage: "[--team <key|id>] [--dry-run | --apply] | --run <id> | --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply]";
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "key|id";
            readonly summary: "Audit that Linear team's Canon only";
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Propose and file nothing (the default)";
        }, {
            readonly name: "--apply";
            readonly takesValue: false;
            readonly summary: "File each proposal for review, or with --reset-tombstones clear";
        }, {
            readonly name: "--run";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "Wait for and print a run already started";
        }, {
            readonly name: "--reset-tombstones";
            readonly takesValue: false;
            readonly summary: "Forget rejected proposals; without --apply, count them";
        }, {
            readonly name: "--hash";
            readonly takesValue: true;
            readonly valueName: "8hex";
            readonly summary: "With --reset-tombstones: only the entry with this hash";
        }];
    };
    readonly "socrates consult": {
        readonly summary: "Print a living doc, or a brief of several, from the Socrates endpoint";
        readonly json: true;
        readonly usage: "[--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...]";
        readonly flags: readonly [{
            readonly name: "--canon";
            readonly takesValue: false;
            readonly summary: "Print the Canon: the team's and the org's with --project, --team or --issue, else the org's";
        }, {
            readonly name: "--practices";
            readonly takesValue: false;
            readonly summary: "Print the project's Practices doc";
        }, {
            readonly name: "--brief";
            readonly takesValue: false;
            readonly summary: "Print Canon and the project's docs together (the default)";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The enrolled project; required when the org enrols several";
        }, {
            readonly name: "--issue";
            readonly takesValue: true;
            readonly valueName: "key";
            readonly summary: "Resolve --project from this Linear issue's project (e.g. ABC-123)";
        }, {
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "key|id";
            readonly summary: "With --canon: that Linear team's Canon, then the org's";
        }, {
            readonly name: "--org-canon";
            readonly takesValue: false;
            readonly summary: "With --canon: the org's Canon only";
        }, {
            readonly name: "--index";
            readonly takesValue: false;
            readonly summary: "Print a one-line index of active entries (plus 1-Pager intact)";
        }, {
            readonly name: "--raw";
            readonly takesValue: false;
            readonly summary: "Print verbatim Linear markdown including sources, metadata and superseded entries";
        }, {
            readonly name: "--get";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "Fetch specific entries by ID or 8-hex hash (repeatable or comma-separated)";
        }, {
            readonly name: "--query";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Filter active entries matching all whitespace-separated terms";
        }, {
            readonly name: "--section";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "name";
            readonly summary: "Filter active entries whose section heading contains this text";
        }];
    };
    readonly "socrates export-review": {
        readonly summary: "Compile Canon and the project's decisions into review criteria";
        readonly json: true;
        readonly usage: "[--project <name>] [--out <path> [--check]] [--public]";
        readonly flags: readonly [{
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "The enrolled project; required when the org enrols several";
        }, {
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "Write the block into this file, such as REVIEW.md";
        }, {
            readonly name: "--check";
            readonly takesValue: false;
            readonly summary: "Write nothing; exit 1 when --out's block differs from the compiled one";
        }, {
            readonly name: "--public";
            readonly takesValue: false;
            readonly summary: "Export project decisions only (excluding org-wide Canon), omit hashes and scrub private references for public repos";
        }];
    };
    readonly "socrates status": {
        readonly summary: "Print the pending count, the open review Epics and one candidate's state";
        readonly json: true;
        readonly usage: "[--candidate <id>]";
        readonly flags: readonly [{
            readonly name: "--candidate";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "Also show this candidate's state, as submit printed its id";
        }];
    };
    readonly "socrates evidence": {
        readonly summary: "Print one stored evidence fragment, by the id submit printed";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<fragment-id>";
    };
    readonly "socrates policy": {
        readonly summary: "Print the org's scoring policy, and refresh the cached copy";
        readonly json: true;
        readonly usage: "[--cached]";
        readonly flags: readonly [{
            readonly name: "--cached";
            readonly takesValue: false;
            readonly summary: "Print the cached policy; make no request and need no login";
        }];
    };
}>;
export default _default;
