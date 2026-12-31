/**
 * submit.ts — `eris socrates submit`, loaded only when `eris socrates`
 * dispatches (the manifest is ./index.ts).
 *
 * Sends one candidate to `<url>/v1/socrates/submit` with the bearer `eris
 * login` wrote, and prints the receipt. The url and token come from the SDK's
 * credential resolvers, the same ones `eris yak` uses.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over every
 *     field: a gitleaks hit refuses the candidate (`socrates-secret-detected`)
 *     and no flag reaches past it; our redaction classes rewrite their matches.
 *     The request body is scanned again, string leaf by string leaf, right
 *     before the fetch.
 *   - A redaction class is let through only by name (`--allow-redaction
 *     <class>`, a member of `REDACTION_CLASSES`) with a reason. An override
 *     that let text through files one `eris yak issue --vendor` before the
 *     POST; the yak names classes, fields and counts, never the text. A yak
 *     that is not delivered is a WARN, as yak failures are everywhere.
 *   - The request body is the contract's parse of the scanned candidate;
 *     nothing else reaches the wire. A candidate that fails it never leaves
 *     the machine.
 *   - A response body is read only through `SocratesSubmitResponse`, by
 *     ./client.ts, which owns the exchange's own invariants.
 *   - A `prd` or `conflict` candidate is sent only when socrates-core's
 *     `issueEntryOf` files its (redacted) statement; the server runs the same
 *     check before it files the issue. It is never scored, so it takes no
 *     `--answer`, `--override` or `--unfit`.
 *   - With `--answer`, the body carries the classification stamp: the inputs
 *     eris scored (answers, overrides, the repo's `eris.yaml` layer) and the
 *     org policy hash it scored against, never a verdict. The answers and
 *     overrides are checked as `classify` checks them, and a repo layer looser
 *     than the org policy is refused, before anything is sent. The policy is
 *     fetched (one GET) first when none is cached or it is over an hour old.
 *     A `prd` or `conflict` takes no stamp: its body and exchange carry none.
 *   - A receipt that says the server reclassified the stamp prints a WARN and
 *     refreshes the cached policy, so the next stamp carries the current hash;
 *     a cache for a rubric this build does not know is left as is, and the WARN says so.
 *   - A stamp (answers or unfit) carries the cached policy's hash only when the
 *     cache is for this rubric, else this rubric's default policy hash.
 *   - A decision or practice is stamped: it carries `--answer` or, for a
 *     decision only, `--unfit`, and a submit with neither is refused
 *     (`socrates-stamp-required`) with nothing sent. A practice is written
 *     straight to the Practices doc, so it is never an item a person answers
 *     and is never unfit. A policy hash older than an hour is fetched again before it is
 *     stamped (`readFreshPolicy`).
 *   - With `--unfit`, the body carries the unfit stamp instead: the rubric
 *     version and its policy hash, the hypothesis and up to five evidence
 *     entries, never answers. The hypothesis and every evidence entry go
 *     through `prepareOutbound` with the other fields, and the stamp does not
 *     read the repo's `eris.yaml`. A receipt without the `unfit` echo means the
 *     server did not read the field: that is a failure, never a success.
 *   - `--fragment <path>#L<x>-L<y>` reads a line range of a committed file (./fragment.ts) into
 *     a fragment. Its content and provenance join the fields `prepareOutbound` scans before any
 *     request, so a fragment holding a secret never leaves the machine. With `--unfit` the
 *     fragments go inline with the stamp, the way the server files their provenance on the review
 *     issue; otherwise each is posted as its own fragment object linked to the receipt's
 *     candidate, after the submit, its body scanned again first. Only the provenance of a
 *     fragment ever reaches the candidate's review issue; its content goes only to the fragment.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export { type SocratesDeps } from "./client";
/** WARN lines this module prints; each has a docs/ERRORS.md heading. */
export type SocratesWarnSlug = "socrates-export-truncated" | "socrates-redacted" | "socrates-override-unused" | "socrates-override-unreported" | "socrates-reclassified";
export declare const SOCRATES_USAGE = "Usage: eris socrates <command>\n\nCommands:\n  classify  Score one candidate's rubric answers locally and print the verdict\n  consult   Print a living doc, or a brief of several, from the Socrates endpoint\n  discover  List the commits in this repo since the processed-source cursor\n  dream     Audit the org's Canon and propose entries to retire, demote or fold (an org admin's)\n  enrol     Enrol a Linear project in Socrates, or unenrol it (an org admin's)\n  evidence  Print one stored evidence fragment, by the id submit printed\n  export-review\n            Compile Canon and the project's decisions into review criteria\n  harmonize Auto-apply clean single-project decisions and carry over exceptions (an org admin's)\n  policy    Print the org's scoring policy, and refresh the cached copy\n  resolve   Resolve a closed review Epic on the server and print what it did\n  revert    Supersede a previously applied living-doc entry and post a revert receipt (an org admin's)\n  scope     List the actively enrolled projects with their repos, packages, URLs and surfaces\n  settings  Read and change the org's Socrates settings (policy, harmonize, enrolment, assets, health, usage, Canon, team)\n  status    Print the pending count, the open review Epics and one candidate's state\n  submit    Submit one candidate (a decision, practice, PRD or conflict) for review\n\nRun 'eris socrates <command> --help' for its flags.\n";
export declare const SUBMIT_USAGE: string;
export declare function runSocrates(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
