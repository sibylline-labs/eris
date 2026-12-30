/**
 * export-review.ts — `eris socrates export-review [--project <name>] [--out <path>] [--public]`,
 * loaded only when it dispatches (./submit.ts routes the group).
 *
 * Reads Canon and the project's Load-Bearing Decisions (or only the project's Load-Bearing Decisions
 * under `--public`, excluding org-wide private Canon), and compiles their active entries into review
 * criteria (`eris/socrates-core`): the delimited block on stdout, the same block written into `--out`,
 * or `{criteria}` under `--output json`.
 *
 * `--check` compares instead of writing: exit 0 when `--out` already holds the compiled block, else
 * `socrates-export-drifted` (exit 1), so CI can hold a repo's criteria to its living docs.
 *
 * Invariants:
 *   - `--check` never writes, and needs `--out`.
 *   - `--public` never fetches or emits org-wide Canon: only the project's Load-Bearing Decisions
 *     are read, with hashes omitted and private links/keys/labels deterministically scrubbed.
 *   - All or nothing except an absent project `lbd` doc (HTTP 404 `socrates_doc_not_found`), which
 *     warns (`socrates-doc-unavailable`) and exports Canon alone (or an empty project-decisions
 *     block under `--public`): any other refusal, a missing `canon` doc in private mode, or a doc
 *     with no section in force writes and prints nothing, so an outage never empties a repo's
 *     criteria.
 *   - Only the block between the markers of `--out` changes, and the file is written only when it does.
 *   - Doc text is stripped of terminal controls before it is compiled.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const EXPORT_REVIEW_USAGE = "Usage: eris socrates export-review [--project <name>] [--out <path> [--check]] [--public]\n\nCompile the active entries of Canon and the project's Load-Bearing Decisions into review criteria.\nSuperseded entries are left out. The same docs always give the same text.\n\n  --project <name>   the enrolled project; required when the org enrols several\n  --out <path>       write the block into this file (such as REVIEW.md), between its\n                     '<!-- socrates-review:begin -->' and '<!-- socrates-review:end -->' lines;\n                     the rest of the file is kept, and a missing file is created\n  --check            with --out, write nothing: exit 0 when the file already holds the\n                     compiled block, exit 1 (socrates-export-drifted) when it differs,\n                     lacks the markers or is missing\n  --public           export only the project's Load-Bearing Decisions (excluding org-wide\n                     Canon), omit entry hashes and deterministically scrub private links,\n                     tracker keys and internal labels so the block is safe to commit in a\n                     public repository; pass --public with --check as well\n\nWithout --out the block is printed. --output json prints {criteria: [{name, instructions}], omitted}\ninstead of the block; each criterion fits Linear's review criterion fields.\n\nSign in first with 'eris login'.\n";
export declare function runExportReview(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
