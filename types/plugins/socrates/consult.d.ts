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
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
import { type SocratesDocKind } from "./socrates-contract.v1.verbs";
type DocKind = typeof SocratesDocKind.Type;
/** WARN lines this module prints; each has a docs/ERRORS.md heading. */
export type SocratesWarnSlug = "socrates-doc-unavailable" | "socrates-ref-not-found" | "socrates-canon-leg-unset";
/** The brief's docs, in the order they print: the project's own docs lead, Canon (team, then org) follows the Load-Bearing Decisions, and Practices come last. */
export declare const BRIEF_DOCS: readonly DocKind[];
export declare const CONSULT_USAGE = "Usage: eris socrates consult [--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...]\n\nRead living docs from the Socrates endpoint and print active entries (compact by default).\n\n  --canon              the Canon: with --project, --team or --issue, the team's Canon then the org's; alone, the org's\n  --practices          the project's Practices doc\n  --brief              the project's 1-Pager, Load-Bearing Decisions, then Canon (the project's team Canon and\n                       the org's), Key Assumptions, Retro Findings and Practices, each under a\n                       '<!-- eris socrates consult: <doc> <url> -->' line (the default when no flag is given)\n  --project <name>     the enrolled project; required when the org enrols several\n  --issue <key>        resolve --project from this Linear issue's project (e.g. ABC-123; not with --project, --team or --org-canon)\n  --team <key|id>      with --canon: that Linear team's Canon then the org's (not with --project or --issue)\n  --org-canon          with --canon: the org's Canon only (not with --project, --team or --issue)\n  --index              one-line index per active entry (1-Pager intact) for progressive lookup\n  --raw                verbatim Linear markdown including sources, metadata and superseded entries\n  --get <ref>          fetch specific entries by ID, 8-hex hash, or an ID the entry folded (repeatable or comma-separated)\n  --query <text>       filter active entries matching all whitespace-separated terms\n  --section <name>     filter active entries whose section heading contains this text (repeatable)\n\nCompact text output omits '## Superseded' and metadata lines (sources, scope, dates) while keeping\nentry IDs/hashes, statements, active amendments and '## Open conflicts'. Combine '--get <ref>' with\n'--raw' to inspect full sources for one entry.\n\nA doc the org does not have is skipped in a brief with a WARN naming it (and the settings link when the\nendpoint sent one); a brief that read nothing fails. '--canon' with no Canon doc chosen fails with the\nlink to the setting. When only one of the team and org Canons is chosen, that one is printed with a WARN\nnaming the other; only when neither is chosen does it fail. Doc text is shown with terminal control\ncharacters removed.\n\n--output json prints {docs: [{doc, title, url, markdown, fetched_at, contract_version, sources?}],\nunavailable: [{doc, status, code, detail, settings?}], contract_version}; a Canon doc carries sources:\n[{tier, team_key?, title, url}] when the endpoint served it by tier. With --index, --get, --query or --section,\neach doc carries its projected markdown and entries, plus view and missing_refs at top level.\n\nSign in first with 'eris login'.\n";
export declare function runConsult(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
export {};
