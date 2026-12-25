/**
 * evidence.ts — `eris socrates evidence <fragment-id>`, loaded only when `eris socrates evidence`
 * dispatches (./submit.ts routes the group).
 *
 * Reads one stored evidence fragment back from the endpoint, whole: its kind, provenance and
 * content. Linear never carries a fragment's content, so this is how a reviewer reads it. A read:
 * one GET with no body.
 *
 * Invariants:
 *   - The id is the contract's parse of `{fragment_id}`, scanned by `eris/outbound-scan` before it
 *     is sent, and percent-encoded into the path, so it names one path segment and nothing else;
 *     `.` and `..`, which encoding leaves as dot segments fetch resolves, are refused.
 *   - The reply is read only through `SocratesEvidenceGetResponse`, and must be the fragment that
 *     was asked for: another id is `socrates-bad-response`.
 *   - `--output json` prints the decoded record; text has terminal control characters removed
 *     (`printable`), and the content keeps its newlines and tabs (`printableMarkdown`).
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const EVIDENCE_USAGE = "Usage: eris socrates evidence <fragment-id>\n\nRead one evidence fragment from the Socrates endpoint and print it:\n'fragment: <id>', 'kind: <kind>', 'provenance: <provenance>', 'expires: <time>'\nand 'candidate: <id>' when it is linked to one, then a blank line and the\nfragment's content. --output json prints {fragment_id, candidate_id?, kind,\nprovenance, content, created_at, expires_at, contract_version}.\n\n  <fragment-id>  a fragment id, as 'eris socrates submit --fragment' prints it\n\nA fragment is deleted when its candidate resolves, after 30 days at most, and\nwhen the org cancels.\n\nSign in first with 'eris login'.\n";
export declare function runEvidence(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
