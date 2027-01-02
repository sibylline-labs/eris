/**
 * The socrates plugin's manifest: `eris socrates submit`, `classify`,
 * `resolve`, `discover`, `consult`, `export-review`, `status`, `policy`, `evidence`, `enrol`,
 * `scope` and `settings` as registry rows plus a handler thunk (docs/dev/PLUGINS.md).
 *
 * No `product`: every install has the verbs, and the endpoint answers an
 * unentitled workspace with a subscribe link, which the verb prints.
 */

import { definePlugin } from "../../src/cli/plugin";

export default definePlugin({
  name: "socrates",
  rows: {
    socrates: { impl: "ts", summary: "Send decision candidates to a Socrates endpoint" },
    "socrates submit": {
      summary: "Submit one candidate (a decision, practice, PRD or conflict) for review",
      json: true,
      usage: "--title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>] [--scope <text>] [--section <text>] [--evidence <text>] [--target <doc>] [--now] (--answer <question>=<answer>... [--override <gate>=<reason>]... | --unfit --hypothesis <text> [--evidence-file <path|->]) [--fragment <path>#L<x>[-L<y>]]... [--allow-redaction <class> --override-reason <text>]",
      flags: [
        { name: "--kind", takesValue: true, valueName: "kind", summary: "decision (default), practice, prd or conflict" },
        { name: "--title", takesValue: true, valueName: "text", summary: "The candidate's title: one line, 80 characters at most (66 for a prd)" },
        { name: "--statement", takesValue: true, valueName: "text", summary: "The candidate's statement, 4000 characters at most; a decision is one line" },
        { name: "--source", takesValue: true, valueName: "url", summary: "An absolute http(s) link to where it was decided" },
        { name: "--project", takesValue: true, valueName: "name", summary: "The project this belongs to, by name or id" },
        { name: "--scope", takesValue: true, valueName: "text", summary: "A one-line scope, such as repo or org" },
        { name: "--section", takesValue: true, valueName: "text", summary: "A one-line target section heading" },
        { name: "--evidence", takesValue: true, valueName: "text", summary: "A one-line evidence summary or fragment provenance" },
        { name: "--target", takesValue: true, valueName: "doc", summary: "The living doc kind to write to (one_pager, lbd, ka, retro, canon, practices)" },
        { name: "--now", takesValue: false, summary: "File under today's review Epic straight away" },
        { name: "--answer", takesValue: true, repeatable: true, valueName: "question>=<answer", summary: "A rubric answer, one per question; stamps a decision or practice" },
        { name: "--override", takesValue: true, repeatable: true, valueName: "gate>=<reason", summary: "Bypass a rejecting gate, with a one-line reason" },
        { name: "--allow-redaction", takesValue: true, repeatable: true, valueName: "class", summary: "Send what this redaction class matched as written" },
        { name: "--override-reason", takesValue: true, valueName: "text", summary: "Why the allowed redaction match is not a secret" },
        { name: "--unfit", takesValue: false, summary: "Send a decision the rubric cannot express as a hypothesis plus evidence" },
        { name: "--hypothesis", takesValue: true, valueName: "text", summary: "What you think the decision is, 1000 characters at most (with --unfit)" },
        { name: "--evidence-file", takesValue: true, file: true, valueName: "path|-", summary: "A JSON array of evidence entries, or - for stdin (with --unfit)" },
        { name: "--fragment", takesValue: true, repeatable: true, file: true, summary: "Send lines of a committed file as an evidence fragment" },
      ],
    },
    "socrates classify": {
      summary: "Score one candidate's rubric answers locally and print the verdict",
      json: true,
      usage: "(--title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>] --answer <question>=<answer>... | --request <json>) [--override <gate>=<reason>]...",
      flags: [
        { name: "--kind", takesValue: true, valueName: "kind", summary: "decision, practice, prd or conflict" },
        { name: "--title", takesValue: true, valueName: "text", summary: "The candidate's title: one line, 80 characters at most (66 for a prd)" },
        { name: "--statement", takesValue: true, valueName: "text", summary: "The candidate's statement; a decision is one line" },
        { name: "--source", takesValue: true, valueName: "url", summary: "An absolute http(s) link to where it was decided" },
        { name: "--project", takesValue: true, valueName: "name", summary: "The project this belongs to, by name or id" },
        { name: "--answer", takesValue: true, repeatable: true, valueName: "question>=<answer", summary: "A rubric answer, one per question, from what you observed" },
        { name: "--override", takesValue: true, repeatable: true, valueName: "gate>=<reason", summary: "Bypass a rejecting gate, with a one-line reason" },
        { name: "--request", takesValue: true, valueName: "json", summary: "The whole candidate and its answers as JSON, instead of the flags" },
      ],
    },
    "socrates resolve": {
      summary: "Resolve a closed review Epic on the server and print what it did, amending Done entries first",
      json: true,
      pos: ["epic?"],
      usage: "<epic> [--amend <child>=<path>]...",
      flags: [{ name: "--amend", takesValue: true, repeatable: true, valueName: "child>=<path", summary: "Edit a Done child from a JSON file before it is written" }],
    },
    "socrates harmonize": {
      summary: "Auto-apply clean single-project decisions and carry over exceptions (an org admin's)",
      json: true,
      usage: "[--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>] [--timeout <seconds>]",
      flags: [
        { name: "--epic", takesValue: true, valueName: "id", summary: "Sweep only this review Epic (identifier or id)" },
        { name: "--force", takesValue: false, summary: "Apply clean entries immediately without waiting for the veto window" },
        { name: "--filter-nfr-conflicts", takesValue: false, summary: "Dismiss compliance-only NFR conflict cards during the sweep" },
        { name: "--limit", takesValue: true, valueName: "n", summary: "Maximum open Epics to scan in an org-wide sweep (1-50)" },
        { name: "--timeout", takesValue: true, valueName: "seconds", summary: "How long to wait for the sweep to answer (1-900, default 30)" },
      ],
    },
    "socrates revert": {
      summary: "Supersede a previously applied living-doc entry and post a revert receipt (an org admin's)",
      json: true,
      usage: "(--candidate <id> | --entry <id>) [--reason <text>]",
      flags: [
        { name: "--candidate", takesValue: true, valueName: "id", summary: "The candidate id to revert" },
        { name: "--entry", takesValue: true, valueName: "id", summary: "The living-doc entry id to revert (pass --candidate if ambiguous)" },
        { name: "--reason", takesValue: true, valueName: "text", summary: "Optional reason recorded on the superseded entry (<= 500 chars)" },
      ],
    },
    "socrates settings": { summary: "Read and change the org's Socrates settings (policy, harmonize, enrolment, assets, health, usage, Canon, team)" },
    "socrates settings harmonize": {
      summary: "Show or change opt-in auto-harmonize and end-condition escalation settings (an org admin's)",
      json: true,
      usage: "[--auto on|off] [--veto-hours <n>] [--source-comment on|off] [--exception-card on|off] [--operator-ask on|off]",
      flags: [
        { name: "--auto", takesValue: true, valueName: "on|off", summary: "Turn nightly exception-only auto-harmonize on or off" },
        { name: "--veto-hours", takesValue: true, valueName: "n", summary: "Hours a review Epic waits before clean entries auto-apply (1-168)" },
        { name: "--source-comment", takesValue: true, valueName: "on|off", summary: "Comment on the source issue on an end-condition rejection" },
        { name: "--exception-card", takesValue: true, valueName: "on|off", summary: "File a needs-input Exception sub-issue on an end-condition rejection" },
        { name: "--operator-ask", takesValue: true, valueName: "on|off", summary: "Raise an Operator Ask on an end-condition rejection" },
      ],
    },
    "socrates settings team": {
      summary: "Set or clear the Linear team a project's review Epics file on (an org admin's)",
      json: true,
      pos: ["team?"],
      usage: "<team> [--project <name>] | --clear [--project <name>]",
      flags: [
        { name: "--project", takesValue: true, valueName: "name", summary: "The enrolled project; required when the org enrols several" },
        { name: "--clear", takesValue: false, summary: "Remove the override" },
      ],
    },
    "socrates settings policy": {
      summary: "Show the org's scoring policy, or change it (an org admin's), with a preview",
      json: true,
      usage: "[--threshold <n>] [--verbosity <v>] [--escalation <e>] [--reporting <r>] [--auto-resolve on|off] [--gate <key>=on|off]... [--weight <key>=<n>]... [--preview]",
      flags: [
        { name: "--threshold", takesValue: true, valueName: "n", summary: "The score a candidate must reach" },
        { name: "--verbosity", takesValue: true, valueName: "v", summary: "spine, load_bearing, considered, chatty or everything" },
        { name: "--escalation", takesValue: true, valueName: "e", summary: "off, evidence or connected_repos" },
        { name: "--reporting", takesValue: true, valueName: "r", summary: "pulse, epic_comment or none" },
        { name: "--auto-resolve", takesValue: true, summary: "Whether a closed review Epic resolves its entries" },
        { name: "--gate", takesValue: true, repeatable: true, summary: "Turn a gate the policy already has on or off" },
        { name: "--weight", takesValue: true, repeatable: true, valueName: "key>=<n", summary: "Set a gate's weight" },
        { name: "--preview", takesValue: false, summary: "Print what the change would alter and send nothing" },
      ],
    },
    "socrates settings enrolment": {
      summary: "List the enrolled projects and their Linear links, or enrol or unenrol one (an org admin's)",
      json: true,
      pos: ["project?"],
      usage: "[<project> [--remove]]",
      flags: [{ name: "--remove", takesValue: false, summary: "Unenrol the project instead" }],
    },
    "socrates settings projects": { summary: "List the Linear projects that can be enrolled, and which already are (an org admin's)", json: true, usage: "" },
    "socrates settings assets": {
      summary: "Show the repos, packages, URLs and surfaces an enrolled project owns, or bind them (an org admin's)",
      json: true,
      pos: ["project?"],
      usage: "<project> [--repo <owner/name>]... [--package <pkg>]... [--url <https://...>]... [--surface <kind>]...",
      flags: [
        { name: "--repo", takesValue: true, repeatable: true, valueName: "owner/name", summary: "A GitHub repo; those given replace the list" },
        { name: "--package", takesValue: true, repeatable: true, valueName: "pkg", summary: "A published package; those given replace the list" },
        { name: "--url", takesValue: true, repeatable: true, valueName: "https://...", summary: "A live https URL; those given replace the list" },
        { name: "--surface", takesValue: true, repeatable: true, valueName: "kind", summary: "A surface kind, such as docs or mcp; those given replace the list" },
      ],
    },
    "socrates scope": { summary: "List the actively enrolled projects with their repos, packages, URLs and surfaces", json: true, usage: "" },
    "socrates enrol": {
      summary: "Enrol a Linear project in Socrates (an org admin's), or unenrol it with --remove",
      json: true,
      pos: ["project?"],
      usage: "<project> [--remove]",
      flags: [{ name: "--remove", takesValue: false, summary: "Unenrol the project instead" }],
    },
    "socrates settings health": { summary: "Print the install (with its Linear scopes), webhook, reconcile and stuck-write health", json: true, usage: "" },
    "socrates settings usage": { summary: "Print the no-credit usage figures: entries, accept and reject rates, overrides", json: true, usage: "" },
    "socrates settings detail": { summary: "Print the open review Epics, label state, filing-team overrides, unreadable projects and policy reset", json: true, usage: "" },
    "socrates settings teams": {
      summary: "List the Linear teams a project's review Epics can file on, and the one they file on now",
      json: true,
      pos: ["project-id?"],
      usage: "<project-id>",
    },
    "socrates settings canon": {
      summary: "Show or choose the org's Canon doc, or with --team a Linear team's (an org admin's)",
      json: true,
      usage: "[--team <key|id>] [--doc <id> | --clear]",
      flags: [
        { name: "--team", takesValue: true, valueName: "key|id", summary: "The Linear team whose Canon to show, choose or clear" },
        { name: "--doc", takesValue: true, valueName: "id", summary: "The Linear document id to use as Canon" },
        { name: "--clear", takesValue: false, summary: "Remove the choice" },
      ],
    },
    "socrates settings doc": {
      summary: "Show or bind a project's living-doc slot to an existing Linear document, with an optional entry-ID prefix (binding is an org admin's)",
      json: true,
      pos: ["slot?"],
      usage: "[<slot> --doc <id> [--prefix <KEY>] | <slot> --clear] [--project <name>]",
      flags: [
        { name: "--doc", takesValue: true, valueName: "id", summary: "The Linear document id to bind the slot to" },
        { name: "--prefix", takesValue: true, valueName: "KEY", summary: "The entry-ID key new entries carry, such as PLAT; the project's initials when omitted" },
        { name: "--clear", takesValue: false, summary: "Remove the binding" },
        { name: "--project", takesValue: true, valueName: "name", summary: "The enrolled project; required when the org enrols several" },
      ],
    },
    "socrates discover": {
      summary: "List the commits in this repo since the processed-source cursor",
      json: true,
      usage: "[--since <rev>] [--limit <n>] | --advance <rev>",
      flags: [
        { name: "--since", takesValue: true, valueName: "rev", summary: "List after this commit instead of the cursor; the cursor stays" },
        { name: "--limit", takesValue: true, valueName: "n", summary: "List at most n commits" },
        { name: "--advance", takesValue: true, valueName: "rev", summary: "Move the cursor forward to this commit once its sources are processed" },
      ],
    },
    "socrates dream": {
      summary: "Audit the org's Canon and propose entries to retire, demote or fold (an org admin's); a dry run unless --apply",
      json: true,
      usage: "[--team <key|id>] [--dry-run | --apply] | --run <id> | --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply]",
      flags: [
        { name: "--team", takesValue: true, valueName: "key|id", summary: "Audit that Linear team's Canon only" },
        { name: "--dry-run", takesValue: false, summary: "Propose and file nothing (the default)" },
        { name: "--apply", takesValue: false, summary: "File each proposal for review, or with --reset-tombstones clear" },
        { name: "--run", takesValue: true, valueName: "id", summary: "Wait for and print a run already started" },
        { name: "--reset-tombstones", takesValue: false, summary: "Forget rejected proposals; without --apply, count them" },
        { name: "--hash", takesValue: true, valueName: "8hex", summary: "With --reset-tombstones: only the entry with this hash" },
      ],
    },
    "socrates consult": {
      summary: "Print a living doc, or a brief of several, from the Socrates endpoint",
      json: true,
      usage: "[--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...]",
      flags: [
        { name: "--canon", takesValue: false, summary: "Print the Canon: the team's and the org's with --project, --team or --issue, else the org's" },
        { name: "--practices", takesValue: false, summary: "Print the project's Practices doc" },
        { name: "--brief", takesValue: false, summary: "Print Canon and the project's docs together (the default)" },
        { name: "--project", takesValue: true, valueName: "name", summary: "The enrolled project; required when the org enrols several" },
        { name: "--issue", takesValue: true, valueName: "key", summary: "Resolve --project from this Linear issue's project (e.g. ABC-123)" },
        { name: "--team", takesValue: true, valueName: "key|id", summary: "With --canon: that Linear team's Canon, then the org's" },
        { name: "--org-canon", takesValue: false, summary: "With --canon: the org's Canon only" },
        { name: "--index", takesValue: false, summary: "Print a one-line index of active entries (plus 1-Pager intact)" },
        { name: "--raw", takesValue: false, summary: "Print verbatim Linear markdown including sources, metadata and superseded entries" },
        { name: "--get", takesValue: true, repeatable: true, valueName: "ref", summary: "Fetch specific entries by ID or 8-hex hash (repeatable or comma-separated)" },
        { name: "--query", takesValue: true, valueName: "text", summary: "Filter active entries matching all whitespace-separated terms" },
        { name: "--section", takesValue: true, repeatable: true, valueName: "name", summary: "Filter active entries whose section heading contains this text" },
      ],
    },
    "socrates export-review": {
      summary: "Compile Canon and the project's decisions into review criteria",
      json: true,
      usage: "[--project <name>] [--out <path> [--check]] [--public]",
      flags: [
        { name: "--project", takesValue: true, valueName: "name", summary: "The enrolled project; required when the org enrols several" },
        { name: "--out", takesValue: true, file: true, valueName: "path", summary: "Write the block into this file, such as REVIEW.md" },
        { name: "--check", takesValue: false, summary: "Write nothing; exit 1 when --out's block differs from the compiled one" },
        { name: "--public", takesValue: false, summary: "Export project decisions only (excluding org-wide Canon), omit hashes and scrub private references for public repos" },
      ],
    },
    "socrates status": {
      summary: "Print the pending count, the open review Epics and one candidate's state",
      json: true,
      usage: "[--candidate <id>]",
      flags: [{ name: "--candidate", takesValue: true, valueName: "id", summary: "Also show this candidate's state, as submit printed its id" }],
    },
    "socrates evidence": {
      summary: "Print one stored evidence fragment, by the id submit printed",
      json: true,
      pos: ["id?"],
      usage: "<fragment-id>",
    },
    "socrates policy": {
      summary: "Print the org's scoring policy, and refresh the cached copy",
      json: true,
      usage: "[--cached]",
      flags: [{ name: "--cached", takesValue: false, summary: "Print the cached policy; make no request and need no login" }],
    },
  },
  handlers: {
    socrates: async () => (await import("./submit")).runSocrates,
  },
  jsonFix: `  eris socrates submit                     {candidate_id, deduped, contract_version, classification?,
                                            unfit?: {state}, evidence?: [{fragment_id, provenance,
                                            expires_at}], redactions, overrides}
  eris socrates classify                   {verdict, rubric_version, score?, threshold?, breakdown?,
                                            gate?, answer?, feature?, route?, reason?, overrides,
                                            policy_hash?, repo_policy?, meta: {_links: {override?}}}
  eris socrates resolve                    {epic, outcome, applied, carried_over, carry_over_epic?,
                                            amended?, reporting, contract_version}
  eris socrates harmonize                  {epics_scanned, epics_closed, zombie_epics_reconciled,
                                            auto_applied, human_applied, human_rejected,
                                            exceptions_carried, judgements_queued, nfr_checks_queued,
                                            entries: [{candidate_id, entry_id, issue_identifier,
                                            doc_url}], contract_version}
  eris socrates revert                     {candidate_id, entry_id, doc_id, doc_url, status,
                                            contract_version}
  eris socrates consult                    {docs: [{doc, title, url, markdown, fetched_at,
                                            contract_version}], unavailable: [{doc, status, code,
                                            detail, settings?}], contract_version}
  eris socrates export-review              {criteria: [{name, instructions}], omitted}
  eris socrates settings harmonize         {harmonize: {auto_harmonize, veto_window_hours,
                                            end_condition_escalation} | null, contract_version}
  eris socrates settings team              {project, override: {id, key}?, filing_team: {id, key,
                                            source}, contract_version}
  eris socrates settings policy            {policy: {rubric_version, version, source, policy_hash, policy,
                                            updated_at}, contract_version}; with a change: the receipt
                                            {rubric_version, policy_version, policy_hash, policy,
                                            canon_doc_id, contract_version}; --preview: {preview, version,
                                            policy_hash, policy, draft, changes: [{field, from, to}],
                                            contract_version}
  eris socrates settings enrolment         {projects: [{id, name, source, url}], contract_version}; with a
                                            <project>: the receipt {project, enrolled, source,
                                            contract_version}
  eris socrates settings projects          {projects: [{id, name, url, enrolled, source, readable}],
                                            contract_version}
  eris socrates enrol                      the same receipt: {project, enrolled, source, contract_version}
  eris socrates settings assets            {project, repos, packages, urls, surfaces, contract_version}
  eris socrates scope                      {canon_hash?, projects: [{id, name, team_id?, repos, packages,
                                            urls, surfaces, canon_hash?}], contract_version}
  eris socrates settings health            {health: {install, webhook, reconcile, stuck}, contract_version}
  eris socrates settings usage             {usage: {window_days, entries, accept_rate, reject_rate,
                                            classifications}, contract_version}
  eris socrates settings detail            {open_epics, labels: {state, missing}, projects: [{id,
                                            override: {id}?}], unreadable_projects, policy_reset?}
  eris socrates settings teams             {teams: [{id, key}], filing_team: {id, key, source}}
  eris socrates settings doc               {docs: [{project, slot, doc_id, entry_prefix}], contract_version};
                                            with <slot> --doc or --clear: {project, slot, binding,
                                            contract_version}
  eris socrates settings canon             {canon: {doc_id}, contract_version}; with --doc or --clear:
                                            the settings receipt
  eris socrates discover                   {repo, cursor, head, sources: [{kind, sha, committed_at,
                                            subject}], truncated}
  eris socrates discover --advance         {repo, cursor}
  eris socrates dream                      {run_id, status, dry_run, proposals, suppressed, tombstones_cleared?,
                                            contract_version}
  eris socrates status                     {rubric_version, policy_hash, pending_candidates,
                                            open_epics: [{epic, project, url, open_children}],
                                            candidate?: {candidate_id, state, issue_url?, doc_url?, entry_id?},
                                            contract_version}
  eris socrates policy                     {rubric_version, policy_hash, cached, fetched_at,
                                            org_policy, policy, repo_policy, repo_policy_path,
                                            changed?: {from, to}, contract_version}
  eris socrates evidence                   {fragment_id, candidate_id?, kind, provenance, content,
                                            created_at, expires_at, contract_version}
`,
});
