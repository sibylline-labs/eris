/**
 * fragment.ts — the evidence `eris socrates submit --fragment <path>#L<x>[-L<y>]` reads: a line
 * range of a file committed in the git repo holding the working directory, as one
 * `{kind, provenance, content}` entry.
 *
 * Invariants:
 *   - The content is the committed blob's lines, never the working tree's: HEAD is resolved once,
 *     and every later read names that sha, so the provenance `<repo>@<sha>:<path>#L<x>-L<y>`
 *     names the commit the content came from. A path that is untracked, or differs from that
 *     commit, is refused rather than sent under a provenance that does not hold it.
 *   - Nothing is scanned here, and nothing leaves the machine. The caller runs every entry's text
 *     through `eris/outbound-scan` with the candidate's fields before any request.
 *   - A path the user gives is resolved against the working directory once (`ls-files`); every
 *     later read takes the repo-relative path and runs at the repo root, so a run from a
 *     subdirectory checks the same file it sends.
 *   - Every `git` call goes through the SDK's subprocess adapter with a deadline, one at a time.
 *   - A refusal is `socrates-evidence-invalid` and names the reference, never the file's text.
 *   - The repo part of the provenance carries no remote credentials.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
import { type SocratesUnfitEvidence } from "./socrates-contract.v1";
export interface EvidenceRef {
    readonly path: string;
    readonly from: number;
    readonly to: number;
}
/** A reference's path and line range, or the reason it is not one. */
export declare function parseEvidenceRef(ref: string): EvidenceRef | {
    reason: string;
};
/** `owner/name` from a remote url (https, ssh or scp-like), credentials and `.git` dropped; null when it has no such path. */
export declare function repoOfRemote(url: string): string | null;
/** The entry each reference names, in order, read from the commit HEAD resolves to now. */
export declare function readFragments(ctx: VerbContext, deps: SocratesDeps, refs: readonly string[]): Promise<SocratesUnfitEvidence[]>;
