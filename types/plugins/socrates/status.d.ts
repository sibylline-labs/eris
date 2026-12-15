/**
 * status.ts — `eris socrates status [--candidate <id>]`, loaded only when `eris socrates status`
 * dispatches (./submit.ts routes the group).
 *
 * Reads the endpoint's status: how many candidates are pending, which review Epics are open and,
 * when asked, the state of one candidate. A read: one GET with a query and no body.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the request: a gitleaks
 *     hit refuses it (`socrates-secret-detected`). The request is the contract's parse of
 *     `{candidate_id?}`.
 *   - The reply is read only through `SocratesStatusResponse`; `--output json` prints the decoded
 *     record, text prints it with terminal control characters removed (`printable`).
 *   - An answer about a candidate must be about the one that was asked: a reply with no state for
 *     it, or another candidate's, is `socrates-bad-response` (an older server ignores the query
 *     and answers for the org).
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const STATUS_USAGE = "Usage: eris socrates status [--candidate <id>]\n\nAsk the Socrates endpoint what is waiting and print it:\n'pending candidates: <n>', 'open review Epics: <n>' and one line per Epic\n('  <epic>  <project>  <n> open  <url>', <project> being the project UUID or name\nthe endpoint reports). With --candidate, then\n'candidate <id>: <state>', the issue it is filed as, the living doc and entry it was written to (a practice, or a resolved entry) and, when the review Epic's\nverbosity cap holds it, '  held by the verbosity cap until <Mon-DD HH:MMZ>'. --output json prints\n{rubric_version, policy_hash, pending_candidates, open_epics: [{epic, project,\nurl, open_children}], candidate?: {candidate_id, state, issue_url?, held_until?, held_reason?, doc_url?, entry_id?},\ncontract_version}.\n\n  --candidate <id>   a candidate id, as 'eris socrates submit' prints it. State\n                     is pending, filed, needs_input (filed for a person's\n                     answer), resolved or rejected\n\nSign in first with 'eris login'.\n";
export declare function runStatus(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
