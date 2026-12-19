/**
 * consult.ts — `eris socrates consult [--canon|--practices|--brief]`, loaded only when `eris socrates
 * consult` dispatches (./submit.ts routes the group).
 *
 * Reads living docs from the Socrates endpoint, whole, and prints their markdown for the local agent
 * to read or grep as it likes. `--canon` and `--practices` are one GET of the gateway's consult route
 * each; `--brief` is the client-side bundle of six (the route set has no brief route), and a bare
 * `consult` is a brief.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the request: a gitleaks hit
 *     refuses it (`socrates-secret-detected`). The request is the contract's parse of `{doc, project?}`.
 *   - A consult is a read: a GET with a query and no body (./client.ts types the two apart), one
 *     attempt per doc, no retry, no state kept.
 *   - Doc text reaches stdout only through `renderSection`, which strips terminal controls
 *     (`printableMarkdown`). `--output json` carries the server's text unmodified, as JSON.
 *   - A reply must be the doc that was asked for; one that names another doc is `socrates-bad-response`.
 *   - Output is held back until every doc is read: a refusal that aborts a brief prints no half-brief.
 *   - A brief skips a doc only when the endpoint says it is not there (404, 409) and says so on stderr
 *     with the refusal's settings link; any other refusal aborts it. A brief that read no doc fails
 *     with the first refusal.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
import { type SocratesDocKind } from "./socrates-contract.v1.verbs";
type DocKind = typeof SocratesDocKind.Type;
/** WARN lines this module prints; each has a docs/ERRORS.md heading. */
export type SocratesWarnSlug = "socrates-doc-unavailable";
/** The brief's docs, in the order they print: Canon outranks the project docs; Practices come last. */
export declare const BRIEF_DOCS: readonly DocKind[];
export declare const CONSULT_USAGE = "Usage: eris socrates consult [--canon | --practices | --brief] [--project <name>]\n\nRead living docs from the Socrates endpoint, whole, and print their markdown.\n\n  --canon            the org's Canon doc\n  --practices        the project's Practices doc\n  --brief            Canon, then the project's 1-Pager, Load-Bearing Decisions, Key Assumptions,\n                     Retro Findings and Practices, each under a '<!-- eris socrates consult: <doc>\n                     <url> -->' line (the default when no flag is given)\n  --project <name>   the enrolled project; required when the org enrols several\n\nA doc the org does not have is skipped in a brief with a WARN naming it (and the settings link when the\nendpoint sent one); a brief that read nothing fails. '--canon' with no Canon doc chosen fails with the\nlink to the setting. Doc text is shown with terminal control characters removed.\n\n--output json prints {docs: [{doc, title, url, markdown, fetched_at, contract_version}], unavailable:\n[{doc, status, code, detail, settings?}], contract_version}.\n\nSign in first with 'eris login'.\n";
export declare function runConsult(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
export {};
