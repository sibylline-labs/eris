/**
 * open-prs.ts — the pull requests a tpm loop would leave behind: open on GitHub, not a draft, not
 * labelled `train-ready`, and linked to an issue the TPM manages. `eris loop stop` asks before it stops
 * a tpm loop (stop.ts).
 *
 * Invariants:
 *  - the TPM's issues are its own and every open issue of that issue's project; with no project, its
 *    open sub-issues. A pull request is found by its link on an issue (`attachments`);
 *  - whether a pull request is open, a draft or labelled is GitHub's answer (`gh pr list`), never the
 *    copy on the issue;
 *  - it never throws: what could not be read is a line in `unread`, so the caller can go on without it;
 *  - every walk is bounded: `ISSUE_PAGES` pages, one `gh` call per repo under a deadline, and a `gh`
 *    that gives no answer once is not asked again.
 */
import { type Run } from "./deps";
/** The label that hands a pull request to the merge train: nobody has to come back to it. */
export declare const TRAIN_READY = "train-ready";
/** The pull requests left open, as URLs, and what could not be read. */
export interface OpenPrs {
    readonly open: ReadonlyArray<string>;
    readonly unread: ReadonlyArray<string>;
}
/** The pull requests the tpm loop on `key` would leave open with nobody to land them. */
export declare function openTpmPrs(run: Run, key: string): Promise<OpenPrs>;
